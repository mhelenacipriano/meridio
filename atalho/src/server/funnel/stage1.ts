// Stage 1 — broad discovery (cheap, wide).
//   • google_travel_explore per departure group × region. month=0 covers the
//     next six months (the 1/3/6 windows); SerpApi rejects any month beyond
//     that, so the 9/12 windows are filled by deals results only.
//   • google_flights_deals per departure airport (price-anomaly discovery)
//   • the user's own airports are explored one at a time in the main regions,
//     because explore doesn't say which airport of a group a fare leaves from
//   • free sources (Aviasales) are asked about every airport on top, for round
//     trips and for one-way fares, which only they are asked about. The smaller
//     airports are covered this way only, so they cost no searches
// Queries are ranked by expected value and run until each bucket's cycle
// allowance is used. Fresh cached queries are skipped: no repeat spending.

import type { BucketId, LedgerAccount, RegionId, TripType, WindowMonths } from '../../shared/types';
import { countryIso } from '../../shared/countries';
import { isCachedSource } from '../../shared/sources';
import type { Budget } from '../budget/allocator';
import type { Config } from '../config/load';
import type { RegionDef } from '../config/defaults';
import type { ProviderHub } from '../providers/hub';
import { ProviderHub as Hub } from '../providers/hub';
import type { DealsQuery, ExploreQuery, FareObservation } from '../providers/types';
import type { ObservationRow, Store } from '../store/db';
import { windowFor } from './baseline';

export interface PlannedQuery {
  engine: 'explore' | 'deals';
  bucket: BucketId;
  region: RegionId | null;
  origins: string[];
  windows: WindowMonths[];
  query: ExploreQuery | DealsQuery;
  score: number;
  /** A free source, asked by name. */
  provider?: string;
}

export interface YieldLookup {
  /** Smoothed exceptional deals per credit for (airport, region); 1 = average. */
  (origin: string, region: RegionId | null): number;
}

export function regionOfCountry(cfg: Config, iso: string | null): RegionDef | null {
  if (!iso) return null;
  return cfg.regions.find((r) => r.countries.includes(iso)) ?? null;
}

export function enabledAirports(cfg: Config): string[] {
  return cfg.brAirports.filter((a) => a.enabled).map((a) => a.code);
}

/** The airports worth paid searches. */
const coreAirports = (cfg: Config) => cfg.brAirports.filter((a) => a.enabled && a.tier !== 'other').map((a) => a.code);

/** Split airports into explore groups, mixing hubs and regionals so every group has coverage. */
export function departureGroups(cfg: Config, without: string[] = []): string[][] {
  const airports = cfg.brAirports.filter((a) => a.enabled && !without.includes(a.code));
  const hubs = airports.filter((a) => a.tier === 'hub').map((a) => a.code);
  const regional = airports.filter((a) => a.tier === 'regional').map((a) => a.code);
  const size = Math.max(1, cfg.funnel.exploreDepartureGroupSize);
  const n = Math.ceil((hubs.length + regional.length) / size);
  const groups: string[][] = Array.from({ length: n }, () => []);
  [...hubs, ...regional].forEach((code, i) => groups[i % n].push(code));
  return groups.filter((g) => g.length);
}

export function planStage1(
  cfg: Config,
  todayIso: string,
  yieldOf: YieldLookup,
  paused: (origin: string, region: RegionId) => boolean,
  opts: { ownAirports?: string[]; freeProviders?: string[] } = {},
): PlannedQuery[] {
  const plan: PlannedQuery[] = [];
  const trip = cfg.discoveryTripType;
  const own = enabledAirports(cfg).filter((a) => opts.ownAirports?.includes(a)).slice(0, cfg.funnel.maxOwnAirports);
  const near = cfg.windows.filter((w) => w <= 6);

  for (const region of cfg.regions) {
    const alone = cfg.funnel.ownAirportRegions.includes(region.id) ? own : [];
    for (const g of [...alone.map((a) => [a]), ...departureGroups(cfg, alone)]) {
      const active = g.filter((o) => !paused(o, region.id));
      if (!active.length) continue;
      const y = active.reduce((s, o) => s + yieldOf(o, region.id), 0) / active.length;
      // The user's own airports first: those are the fares they filter on.
      const base = region.priority * y * (alone.includes(g[0]) ? 1.2 : 1);
      if (near.length) {
        plan.push({
          engine: 'explore', bucket: region.bucket, region: region.id, origins: active, windows: near, score: base * 1.5,
          query: { origins: active, arrivalArea: region.kgmid, month: 0, tripType: trip, travelDuration: cfg.exploreTravelDuration, currency: cfg.currency },
        });
      }
    }
  }
  for (const a of coreAirports(cfg)) {
    const y = yieldOf(a, null);
    plan.push({
      engine: 'deals', bucket: 'br_europe', region: null, origins: [a], windows: [...cfg.windows], score: 2.5 * y,
      query: { origin: a, tripType: trip, currency: cfg.currency },
    });
  }
  for (const provider of opts.freeProviders ?? []) {
    for (const a of enabledAirports(cfg)) {
      // One-way fares cost nothing from these, so they're collected too.
      for (const tripType of new Set([trip, 'one_way' as const])) {
        plan.push({ engine: 'deals', bucket: 'br_europe', region: null, origins: [a], windows: [...cfg.windows], score: 0, provider, query: { origin: a, tripType, currency: cfg.currency } });
      }
    }
  }
  return plan.sort((x, y) => y.score - x.score);
}

export interface Stage1Result {
  observations: ObservationRow[];
  queries: number;
  credits: number;
  statuses: Record<string, number>;
  /** Planned searches not run: asked recently enough, or over this run's budget allowance. */
  skipped: { recent: number; budget: number };
  /** The last provider error of the run, so the log says why searches fail. */
  lastError?: string;
  /** True when the run gave up because every recent search was failing. */
  stoppedAfterErrors?: boolean;
}

/** An engine that fails this many times in a row is down or misconfigured: skip it until the next run. */
const MAX_CONSECUTIVE_ERRORS = 5;

/** Run planned Stage 1 queries within each bucket's cycle allowance. */
export async function runStage1(
  cfg: Config,
  store: Store,
  hub: ProviderHub,
  budget: Budget,
  plan: PlannedQuery[],
  now: string,
): Promise<Stage1Result> {
  const allowance: Record<BucketId, number> = {
    br_europe: budget.cycleAllowance('br_europe', now),
    br_domestic: budget.cycleAllowance('br_domestic', now),
    other_intl: budget.cycleAllowance('other_intl', now),
  };
  const shares = budget.shares(now);
  const out: Stage1Result = { observations: [], queries: 0, credits: 0, statuses: {}, skipped: { recent: 0, budget: 0 } };
  const errorsInARow: Record<string, number> = {};

  for (const p of plan) {
    const source = `${p.provider ?? ''}|${p.engine}`;
    if ((errorsInARow[source] ?? 0) >= MAX_CONSECUTIVE_ERRORS) continue;
    const cost = p.provider ? 0 : cfg.budget.creditsPerSearch[p.engine];
    // Skip anything still fresh in cache: same question, same answer, no new information.
    const provider = p.provider ?? hub.providers(p.engine)[0]?.id;
    if (!provider) continue;
    const key = Hub.cacheKey(provider, p.engine, p.query);
    if (store.getCache(key, cfg.cache.freshnessHours[p.engine], now)) { out.skipped.recent++; continue; }
    // Far-out windows and low-priority regions are re-searched less often.
    const prio = p.region ? cfg.regions.find((r) => r.id === p.region)!.priority : 3;
    const refresh = Math.min(...p.windows.map((w) => cfg.cache.refreshHoursByWindow[w] ?? 12)) * (prio <= 1 ? cfg.cache.lowPriorityRefreshFactor : 1);
    const last = store.lastSearch(key);
    // A failed search told us nothing (and isn't billed), so it doesn't count as asked.
    if (last && last.status !== 'error' && Date.parse(now) - Date.parse(last.at) < refresh * 3600e3) { out.skipped.recent++; continue; }
    if (cost > 0 && allowance[p.bucket] < cost) { out.skipped.budget++; continue; }

    // Deals results span every region, so their credits are split by bucket share.
    const account: LedgerAccount | ((items: unknown[], credits: number) => Partial<Record<LedgerAccount, number>>) =
      p.engine === 'deals'
        ? (_items, credits) => ({ br_europe: credits * shares.br_europe, br_domestic: credits * shares.br_domestic, other_intl: credits * shares.other_intl })
        : p.bucket;
    const meta = { stage: 'stage1' as const, origins: p.origins, region: p.region, windowMonths: p.windows.length === 1 ? p.windows[0] : Math.max(...p.windows) as WindowMonths, account, gateAccount: p.bucket, provider: p.provider, fallback: p.provider ? false : undefined };
    const res = p.engine === 'explore' ? await hub.explore(p.query as ExploreQuery, meta) : await hub.deals(p.query as DealsQuery, meta);
    if (res.skipped === 'budget') { allowance[p.bucket] = 0; out.skipped.budget++; continue; }
    out.queries++;
    out.credits += res.credits;
    out.statuses[res.status] = (out.statuses[res.status] ?? 0) + 1;
    if (p.engine === 'deals') {
      for (const b of Object.keys(allowance) as BucketId[]) allowance[b] -= res.credits * shares[b];
    } else allowance[p.bucket] -= res.credits;

    if (res.status === 'error') {
      out.lastError = res.message?.replace(/(api_key=)[^&\s]+/gi, '$1***');
      errorsInARow[source] = (errorsInARow[source] ?? 0) + 1;
      if (errorsInARow[source] >= MAX_CONSECUTIVE_ERRORS) out.stoppedAfterErrors = true;
    } else errorsInARow[source] = 0;

    const rows: ObservationRow[] = [];
    for (const item of res.items) {
      const row = toObservation(cfg, item, p, res.provider ?? 'unknown', p.query.tripType, now);
      if (row) rows.push(row);
    }
    // Saved as they arrive: a run takes minutes, and a restart must not lose what was paid for.
    store.addObservations(rows);
    out.observations.push(...rows);
  }
  return out;
}

export function toObservation(cfg: Config, f: FareObservation, p: { engine: 'explore' | 'deals'; region: RegionId | null }, provider: string, tripType: TripType, now: string): ObservationRow | null {
  const iso = f.country ?? countryIso(f.countryName);
  const region = p.region ?? regionOfCountry(cfg, iso)?.id ?? null;
  if (!region) return null;
  // A cached source can answer with a neighbouring airport we don't offer.
  if (isCachedSource(provider) && !(f.origin && enabledAirports(cfg).includes(f.origin))) return null;
  const w = windowFor(f.departDate, now, cfg.windows);
  if (!w) return null;
  return {
    observedAt: now, origin: f.origin, origins: f.origins, dest: f.dest, destName: f.destName, country: iso, region,
    windowMonths: w, tripType, departDate: f.departDate, returnDate: f.returnDate, price: f.price, typical: f.typical,
    stops: f.stops, durationMin: f.durationMin, provider, engine: p.engine, link: f.link ?? null,
  };
}
