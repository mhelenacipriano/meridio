// Minimal JSON API on node:http. Routes:
//   GET  /api/feed?region=europe&airports=GRU,GIG|any&window=6&trip=round_trip&sep=1[&minNights=&maxNights=]
//   POST /api/feed/retry?region=&airports=   try another source (recovery pool)
//   GET  /api/deals/:id            deal card + A/B/C comparison
//   POST /api/deals/:id/recheck    re-price before booking
//   POST /api/deals/:id/booking?strategy=<kind>   who sells it, with links (spends searches)
//   POST /api/gateways/:code/check?airports=&window=[&depart=&return=]   full price for a fare seen in discovery
//   POST /api/compare?from=&to=&depart=&return=   Skyscanner's price for one round trip
//   GET  /api/health               budget, performance, gaps (internal)
//   GET  /api/prefs  PUT /api/prefs
//   GET  /api/meta                 regions, airports, windows (for the UI)
//   GET  /api/notifications
//   POST /api/discover             run one cycle now (internal)
//   GET  /healthz                  liveness, no auth
//
// When a token is configured, every /api request needs `Authorization: Bearer <token>`.

import type { TripLength } from '../shared/dates';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { RegionId, TripType, UserPrefs, WindowMonths } from '../shared/types';
import type { Discovery } from './discovery';
import { bookingOptions } from './booking';
import { dealDetail, feed, health, recheck } from './views';

const REGIONS: RegionId[] = ['europe', 'north_america', 'south_america', 'asia', 'africa', 'oceania', 'brazil_domestic'];
const TRIPS: TripType[] = ['one_way', 'round_trip', 'multi_city', 'open_jaw'];

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

export interface ApiOptions {
  allowAdmin: boolean;
  /** Shared secret; when set, /api requests must send `Authorization: Bearer <token>`. */
  token?: string | null;
}

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Constant-time check of an `Authorization: Bearer …` header against the token. */
export function authorized(header: string | undefined, token: string | null | undefined): boolean {
  if (!token) return true;
  const m = /^Bearer (.+)$/.exec(header ?? '');
  return !!m && timingSafeEqual(digest(m[1]), digest(token));
}

/** `minNights` / `maxNights`: each optional, ignored unless a sensible number of nights. */
function tripLength(q: URLSearchParams): TripLength {
  const nights = (k: string) => { const n = Number(q.get(k)); return Number.isInteger(n) && n > 0 && n <= 365 ? n : undefined; };
  return { min: nights('minNights'), max: nights('maxNights') };
}

export function handler(d: Discovery, opts: ApiOptions) {
  let running: Promise<unknown> | null = null;
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const p = url.pathname;
      if (p === '/healthz') return send(res, 200, { ok: true });
      if (!authorized(req.headers.authorization, opts.token)) return send(res, 401, { error: 'unauthorized' });
      if (req.method === 'GET' && p === '/api/feed') {
        const q = url.searchParams;
        const region = (REGIONS.includes(q.get('region') as RegionId) ? q.get('region') : 'europe') as RegionId;
        const w = Number(q.get('window'));
        const window = (d.cfg.windows.includes(w as WindowMonths) ? w : 6) as WindowMonths;
        const trip = (TRIPS.includes(q.get('trip') as TripType) ? q.get('trip') : 'round_trip') as TripType;
        const ap = q.get('airports');
        const airports = !ap || ap === 'any' ? 'any' : ap.split(',').filter((x) => /^[A-Z]{3}$/.test(x));
        return send(res, 200, feed(d, { region, airports, window, trip, separateTickets: q.get('sep') !== '0', length: tripLength(q) }));
      }
      if (req.method === 'POST' && p === '/api/feed/retry') {
        const q = url.searchParams;
        const region = (REGIONS.includes(q.get('region') as RegionId) ? q.get('region') : 'europe') as RegionId;
        const ap = q.get('airports');
        const airports = !ap || ap === 'any' ? 'any' : ap.split(',').filter((x) => /^[A-Z]{3}$/.test(x));
        return send(res, 200, await d.retryScope(region, airports));
      }
      const gw = p.match(/^\/api\/gateways\/([A-Z]{3})\/check$/);
      if (gw && req.method === 'POST') {
        const ap = url.searchParams.get('airports');
        const airports = !ap || ap === 'any' ? 'any' : ap.split(',').filter((x) => /^[A-Z]{3}$/.test(x));
        const window = d.cfg.windows.find((w) => w === Number(url.searchParams.get('window')));
        const date = (k: string) => { const v = url.searchParams.get(k); return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null; };
        const depart = date('depart');
        const trip = url.searchParams.get('trip') === 'one_way' ? 'one_way' : d.cfg.discoveryTripType;
        return send(res, 200, await d.checkFare(gw[1], airports, window, depart ? { depart, ret: date('return') } : undefined, tripLength(url.searchParams), trip));
      }
      const bk = p.match(/^\/api\/deals\/([a-f0-9]+)\/booking$/);
      if (bk && req.method === 'POST') {
        const out = await bookingOptions(d, bk[1], url.searchParams.get('strategy') ?? 'conventional');
        return out ? send(res, 200, out) : send(res, 404, { error: 'not found' });
      }
      const m = p.match(/^\/api\/deals\/([a-f0-9]+)(\/recheck)?$/);
      if (m && req.method === 'GET' && !m[2]) {
        const out = dealDetail(d, m[1]);
        return out ? send(res, 200, out) : send(res, 404, { error: 'not found' });
      }
      if (m && req.method === 'POST' && m[2]) {
        const out = await recheck(d, m[1]);
        return out ? send(res, 200, out) : send(res, 404, { error: 'not found' });
      }
      if (req.method === 'POST' && p === '/api/compare') {
        if (!d.skyscanner) return send(res, 404, { error: 'not found' });
        const q = url.searchParams;
        const [from, to, departDate, returnDate] = ['from', 'to', 'depart', 'return'].map((k) => q.get(k) ?? '');
        const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
        // Lookups are limited, so only ask about trips the app could actually be showing.
        if (!d.airports().includes(from) || !/^[A-Z]{3}$/.test(to) || !isDate(departDate) || !isDate(returnDate) || departDate < d.clock().slice(0, 10) || returnDate < departDate) {
          return send(res, 400, { error: 'bad trip' });
        }
        return send(res, 200, await d.skyscanner.compare({ from, to, departDate, returnDate }));
      }
      if (req.method === 'GET' && p === '/api/health') return send(res, 200, health(d));
      if (req.method === 'GET' && p === '/api/notifications') return send(res, 200, d.store.notifications());
      if (req.method === 'GET' && p === '/api/prefs') return send(res, 200, d.prefs());
      if (req.method === 'PUT' && p === '/api/prefs') {
        const body = (await readJson(req)) as Partial<UserPrefs>;
        const next = { ...d.prefs(), ...body };
        d.store.setPrefs(next);
        return send(res, 200, next);
      }
      if (req.method === 'GET' && p === '/api/meta') {
        return send(res, 200, {
          regions: d.cfg.regions.map((r) => ({ id: r.id, name: r.name })),
          airports: d.cfg.brAirports.filter((a) => a.enabled).map((a) => ({ code: a.code, city: a.city, tier: a.tier })),
          windows: d.cfg.windows,
          tripType: d.cfg.discoveryTripType,
          tripTypes: d.tripTypes(),
          minPctBelow: d.cfg.feed.minPctBelow,
          providers: d.hub.providerIds(),
          compare: !!d.skyscanner,
        });
      }
      if (req.method === 'POST' && p === '/api/discover') {
        if (!opts.allowAdmin) return send(res, 403, { error: 'admin endpoints disabled' });
        if (running) return send(res, 409, { error: 'a cycle is already running' });
        running = d.runCycle();
        try { return send(res, 200, await running); } finally { running = null; }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { error: (e as Error).message });
    }
  };
}

export function serve(d: Discovery, port: number, opts: ApiOptions, host = '127.0.0.1') {
  const server = createServer(handler(d, opts));
  server.listen(port, host);
  return server;
}
