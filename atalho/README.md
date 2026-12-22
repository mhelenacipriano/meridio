# Meridio: international flight discovery

Meridio finds exceptional international fares from Brazil without the user choosing a
destination or dates. Brazil → Europe comes first. It is built to find as many
exceptional deals as possible per API credit.

- **Server:** Node 22 and TypeScript. The database is `node:sqlite`, so no native dependencies.
- **Web app:** React and Vite, following the *Atalho Flight Deals* design (Modernist design system).

## Run it

```bash
npm install
```

```bash
npm test
```

Offline demo with the mock provider (no API key needed):

```bash
ATALHO_DB=demo.db npm run demo:seed -- 7
```

```bash
ATALHO_PROVIDER=mock ATALHO_DB=demo.db ATALHO_SCHEDULER=0 npm run serve
```

```bash
npm run dev
```

Open http://localhost:5173. Screens: Deals (`#/`), deal detail (`#/deal/:id`), Saved, Alerts and
Discovery health (`#/health`, internal).

Live data:

```bash
SERPAPI_KEY=... npm run discover
```

```bash
SERPAPI_KEY=... npm run serve
```

`discover` runs one cycle. `serve` starts the API and runs a cycle every `scheduler.intervalMinutes`.

### Environment

| Variable | Meaning |
| --- | --- |
| `SERPAPI_KEY` | Primary provider (explore, deals, flights). |
| `SEARCHAPI_KEY` | Fallback provider for explore and deals, used only when SerpApi **errors**. |
| `TRAVELPAYOUTS_TOKEN` | Optional. Aviasales cached fares for every Brazilian airport; uses no search credits. Token from a free [Travelpayouts](https://www.travelpayouts.com) account. Shown as leads to confirm, never as deals. |
| `OMKAR_API_KEY` | Optional. Adds "Compare on Skyscanner" to each fare, through [Omkar Cloud's scraper](https://github.com/omkarcloud/skyscanner-scraper) (free plan: 1,000 lookups a month). It scrapes Skyscanner, so it may stop working and is used at your own risk. |
| `ATALHO_PROVIDER=mock` | Force the offline mock. It is also used when no key is set. |
| `ATALHO_CONFIG` | Config file to merge over the defaults (default `atalho.config.json`). |
| `ATALHO_MONTHLY_CREDITS` | Overrides `budget.monthlyCredits`. |
| `ATALHO_DB` | SQLite file (default `atalho.db`). |
| `ATALHO_SCHEDULER=0` | `serve` without the background cycle. |
| `ATALHO_ADMIN=1` | Enables `POST /api/discover` to trigger a cycle. |
| `PORT` | API port (default 8787). |
| `HOST` | Bind address (default 127.0.0.1). Any other value requires `ATALHO_API_TOKEN`. |
| `ATALHO_API_TOKEN` | Shared secret: every `/api` request must send `Authorization: Bearer <token>`. `/healthz` stays open. |

Keys are read only from the environment, never from config files.

## Deploy (Vercel + Fly.io)

The web app is static and goes on Vercel. The API needs a persistent disk and runs the
discovery timer, so it goes on Fly.io. The browser never talks to Fly directly: it calls the
Vercel function `api/proxy.ts`, which adds the token. Production builds route calls through it
(`.env.production` sets `VITE_API_PROXY=1`).

### 1. API on Fly.io

Install the CLI (https://fly.io/docs/flyctl/install/) and sign in:

```bash
fly auth login
```

Pick a unique app name and put it in `fly.toml` (`app = "..."`). Then, from `atalho/`:

```bash
fly apps create your-app-name
```

```bash
fly volumes create atalho_data --region iad --size 1 -a your-app-name
```

Generate a token and keep it somewhere safe (Vercel needs the same value):

```bash
openssl rand -hex 32
```

```bash
fly secrets set -a your-app-name SERPAPI_KEY=your-serpapi-key ATALHO_API_TOKEN=the-token ATALHO_MONTHLY_CREDITS=your-plan-searches
```

```bash
fly deploy
```

Check it at `https://your-app-name.fly.dev/healthz`. If you lose the token, set a new one with
`fly secrets set` and update it in Vercel.

### 2. Web app on Vercel

1. **Add New → Project**, import this repository.
2. **Root Directory:** `atalho`. Build settings come from `vercel.json`.
3. **Environment Variables:**
   - `ATALHO_API_URL` = `https://your-app-name.fly.dev`
   - `ATALHO_API_TOKEN` = the token from step 1
4. Deploy. Vercel redeploys on every push; the production URL follows your production branch.

### 3. Automatic API deploys (GitHub Actions)

`.github/workflows/atalho-api.yml` runs the type check and tests on every push and pull
request that touches `atalho/`, and deploys the API on pushes to `main`. To turn deploys on:

```bash
fly tokens create deploy -a your-app-name
```

Add the output as the repository secret `FLY_API_TOKEN` (**Settings → Secrets and variables
→ Actions**). Without it, the workflow tests and skips the deploy.

## Configuration

Every list, threshold and percentage lives in `src/server/config/defaults.ts`. Override any part of
it with a JSON file; it is deep-merged and validated at startup (bucket shares must sum to 1, and
floor ≤ initial ≤ ceiling must hold). Example:

```json
{
  "budget": { "monthlyCredits": 20000 },
  "exceptional": { "minPctBelowBaseline": 0.25 },
  "brAirports": [{ "code": "NAT", "enabled": false }]
}
```

Arrays of objects with a `code` or `id` are merged by that key. Anything else replaces the default.

## How it works

1. **Stage 1, broad and cheap** (`funnel/stage1.ts`):
   - `google_travel_explore` per region kgmid × group of Brazilian airports (hubs and regionals interleaved).
   - One search covers the next six months (the 1/3/6-month windows). SerpApi accepts nothing further ahead here, so fares for 9/12 months come only from the deals search.
   - `google_flights_deals` per airport.
   - A query is skipped while it's fresh in the cache, or not yet due under `cache.refreshHoursByWindow`.
2. **Stage 2, scoring with no API calls** (`funnel/stage2.ts`):
   - Score = % below baseline, weighted by baseline confidence. Baselines come from route history, then the provider's typical price, then the regional median, then a seed.
   - Rejections are kept with reasons.
   - Synthetic "cheap gateway + onward" combos get their own small promotion lane.
3. **Stage 3, detailed** (`funnel/stage3.ts`, `google_flights` only):
   - Runs only for promoted candidates (enforced by `FunnelGateError`), within `maxStage3CreditsPerCandidate`.
   - Builds A (one ticket), B (cheap European gateway + separate onward ticket), C (domestic positioning) and B+C. B and C are only searched when Stage 1 data says they can save at least `minExpectedSavingsPct`.
   - If the cheapest fare departs from an airport that isn't one of the user's home airports, A is re-priced from home and the discovered fare becomes C's international ticket.
4. **Comparison** (`costing/compare.ts`):
   - Each strategy carries fares, baggage per carrier, airport transfers, overnight hotel, a missed-connection allowance and door-to-door time.
   - Ranking uses an effective total: cash + risk allowance + value of time.
   - Separate-ticket options are always labeled, with their self-transfer risks.

**Budget** (`budget/allocator.ts`):
- 50/25/25 across Brazil→Europe, domestic and other international, with floors and ceilings.
- Pacing is linear over the month.
- Rebalancing follows each bucket's yield (exceptional deals per 1k credits) and user preference. Each step is limited, and every change is logged with its reason (shown on the health screen).
- Recovery has its own capped pool (`budget.recoveryShare`).

**Coverage** (`coverage/`):
- Every search is logged as `ok`, `partial`, `empty` or `error`. Metrics are reported per airport, region, provider and window.
- An empty result is never read as "no flights". A run of empty results becomes a gap.
- A gap is handled in order: try the alternate provider, then a narrower search if there is evidence of inventory, otherwise pause and re-probe later.
- **Limitation:** an airport inside a multi-airport explore group can't be told apart from its group. Set `funnel.exploreDepartureGroupSize: 1` for per-airport detection, at more credits.

## Assumptions to confirm

- **Airports:** international service for every listed Brazilian airport is **unverified** (`serviceVerifiedOn: null`); the server warns at startup.
- **Defaults:**
  - Home airports default to GRU, GIG, FOR, REC.
  - "Exceptional" means ≥ 30% below baseline, with optional per-region price caps.
  - Discovery runs round trips only. One-way, open-jaw and multi-city are priced at Stage 3 when asked for, and the feed shows a notice for them.
- **Estimates:** costs we have no data feed for are configured estimates: onward fares for screening, domestic positioning, airport transfers (cost and time), hotels and baggage fees. Trains and buses aren't modeled.
- **Provider fields:** the Oceania kgmid (`/m/05nrg`) and SearchAPI.io's `time_period` / `typical_price` mapping should be checked against live responses.
- **Booking:** booking stays external; each ticket links to a Google Flights search.
- **Mock data:** the mock provider is deterministic and only for demos and tests. Its prices aren't realistic. When the API starts with a real key, it deletes all mock data (fares, deals, searches and the credits they were charged), so demo fares never show as real ones.
- **Where to book:** a deal's "Where to book" button asks SerpApi who sells each ticket (`booking_token`). For a round trip, it first fetches the matching return flight (`departure_token`). Each ticket costs up to 3 searches, or 2 one-way, and repeat requests are served from the cache. "Book with …" opens the seller's page with the itinerary filled in.
