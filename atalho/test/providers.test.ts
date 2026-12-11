import { describe, expect, it } from 'vitest';
import { Budget } from '../src/server/budget/allocator';
import { ProviderHub } from '../src/server/providers/hub';
import { SerpApiProvider } from '../src/server/providers/serpapi';
import type { ExploreQuery, FlightProvider, HttpGet, ProviderResponse, FareObservation } from '../src/server/providers/types';
import { Store } from '../src/server/store/db';
import { testConfig } from './helpers';

const cfg = testConfig();
const q: ExploreQuery = { origins: ['GRU', 'FOR'], arrivalArea: '/m/02j9z', month: 0, tripType: 'round_trip', travelDuration: 2, currency: 'BRL' };
const http = (status: number, body: unknown): HttpGet & { urls: string[] } => {
  const urls: string[] = [];
  const f = (async (url: string) => { urls.push(url); return { status, json: async () => body }; }) as unknown as HttpGet & { urls: string[] };
  f.urls = urls;
  return f;
};
const serp = (h: HttpGet) => new SerpApiProvider({ apiKey: 'k', gl: 'br', hl: 'en', timeoutMs: 1000, creditsPerSearch: cfg.budget.creditsPerSearch, http: h });

describe('SerpApi adapter: empty vs error vs partial vs ok', () => {
  it('sends region kgmid and comma-separated departures to google_travel_explore', async () => {
    const h = http(200, { destinations: [] });
    await serp(h).explore(q);
    const u = new URL(h.urls[0]);
    expect(u.searchParams.get('engine')).toBe('google_travel_explore');
    expect(u.searchParams.get('departure_id')).toBe('GRU,FOR');
    expect(u.searchParams.get('arrival_area_id')).toBe('/m/02j9z');
    expect(u.searchParams.get('type')).toBe('1');
  });

  it('maps destinations to fares (ok)', async () => {
    const r = await serp(http(200, { search_metadata: { status: 'Success' }, destinations: [
      { name: 'Lisbon', country: 'Portugal', destination_airport: { code: 'LIS' }, start_date: '2027-03-04', end_date: '2027-03-11', flight_price: 2180, number_of_stops: 0, flight_duration: 430, airline_code: 'TP' },
    ] })).explore(q);
    expect(r.status).toBe('ok');
    expect(r.items[0]).toMatchObject({ dest: 'LIS', country: 'PT', price: 2180, origin: null, origins: ['GRU', 'FOR'] });
    expect(r.credits).toBe(1);
  });

  it("treats Google's no-results message as empty, not as 'no flights' and not as an error", async () => {
    const r = await serp(http(200, { error: "Google Travel Explore hasn't returned any results for this query." })).explore(q);
    expect(r.status).toBe('empty');
    expect(r.items).toEqual([]);
  });

  it('treats an empty list as empty', async () => {
    expect((await serp(http(200, { destinations: [] })).explore(q)).status).toBe('empty');
  });

  it('treats HTTP failures, rate limits, timeouts and bad keys as error (no credits)', async () => {
    for (const [status, body] of [[500, {}], [429, { error: 'Rate limit' }], [401, { error: 'Invalid API key.' }]] as const) {
      const r = await serp(http(status, body)).explore(q);
      expect(r.status).toBe('error');
      expect(r.credits).toBe(0);
    }
    const timeout: HttpGet = async () => { throw new Error('The operation was aborted due to timeout'); };
    expect((await serp(timeout).explore(q)).status).toBe('error');
  });

  it('marks results with unusable items as partial', async () => {
    const r = await serp(http(200, { destinations: [
      { name: 'Lisbon', destination_airport: { code: 'LIS' }, start_date: '2027-03-04', flight_price: 2180 },
      { name: 'Broken', destination_airport: { code: 'XXX' }, start_date: '2027-03-04' },
    ] })).explore(q);
    expect(r.status).toBe('partial');
    expect(r.dropped).toBe(1);
  });

  it('parses google_flights itineraries and price insights', async () => {
    const r = await serp(http(200, {
      best_flights: [{ price: 2310, total_duration: 650, flights: [{ departure_airport: { id: 'GRU', name: 'Guarulhos', time: '2027-04-10 16:20' }, arrival_airport: { id: 'LIS', name: 'Lisbon', time: '2027-04-11 06:10' }, duration: 650, airline: 'TAP', flight_number: 'TP 82' }] }],
      price_insights: { typical_price_range: [3000, 3900] },
    })).flights({ kind: 'one_way', legs: [{ from: ['GRU'], to: ['LIS'], date: '2027-04-10' }], bags: 1, adults: 1, currency: 'BRL' });
    expect(r.status).toBe('ok');
    expect(r.items[0].typicalRange).toEqual([3000, 3900]);
    expect(r.items[0].options[0].segments[0]).toMatchObject({ from: 'GRU', to: 'LIS', carrier: 'TP' });
  });

  it('sends open-jaw as multi_city_json', async () => {
    const h = http(200, {});
    await serp(h).flights({ kind: 'multi_city', legs: [{ from: ['GRU'], to: ['LIS'], date: '2027-04-10' }, { from: ['MAD'], to: ['GRU'], date: '2027-04-20' }], bags: 0, adults: 1, currency: 'BRL' });
    const u = new URL(h.urls[0]);
    expect(u.searchParams.get('type')).toBe('3');
    expect(JSON.parse(u.searchParams.get('multi_city_json')!)).toEqual([{ departure_id: 'GRU', arrival_id: 'LIS', date: '2027-04-10' }, { departure_id: 'MAD', arrival_id: 'GRU', date: '2027-04-20' }]);
  });
});

describe('ProviderHub', () => {
  const fixed = (status: ProviderResponse<FareObservation>['status'], id = 'p1'): FlightProvider & { calls: number } => {
    const p = {
      id, engines: new Set(['explore'] as const), calls: 0,
      async explore() { p.calls++; return { status, items: [], credits: status === 'error' ? 0 : 1, dropped: 0, cached: false, message: status }; },
    };
    return p as unknown as FlightProvider & { calls: number };
  };
  const setup = (providers: FlightProvider[]) => {
    const store = new Store();
    const c = testConfig();
    c.providers.order.explore = providers.map((p) => p.id);
    const now = () => '2026-12-11T12:00:00.000Z';
    return { store, hub: new ProviderHub(providers, c, store, new Budget(c, store), now) };
  };
  const meta = { stage: 'stage1' as const, origins: ['GRU'], region: 'europe' as const, account: 'br_europe' as const };

  it('records empty and error with their own statuses (never as no-flights)', async () => {
    const { store, hub } = setup([fixed('empty')]);
    await hub.explore(q, meta);
    const rows = store.searches('2000-01-01');
    expect(rows.map((r) => r.status)).toEqual(['empty']);
    expect(() => store.db.prepare(`INSERT INTO search_log (at, period, provider, engine, stage, origins, cache_key, status, results, dropped, credits, cached) VALUES ('x','x','x','explore','stage1','GRU','k','no_flights',0,0,0,0)`).run()).toThrow();
  });

  it('caches empties for the freshness window but never caches errors', async () => {
    const e = fixed('empty');
    const a = setup([e]);
    await a.hub.explore(q, meta);
    const again = await a.hub.explore(q, meta);
    expect(e.calls).toBe(1);
    expect(again.cached).toBe(true);
    expect(again.credits).toBe(0);

    const err = fixed('error');
    const b = setup([err]);
    await b.hub.explore(q, meta);
    await b.hub.explore(q, meta);
    expect(err.calls).toBe(2);
  });

  it('falls back to the next provider on error, not on empty', async () => {
    const p1 = fixed('error', 'p1');
    const p2 = fixed('ok', 'p2');
    const { hub } = setup([p1, p2]);
    const r = await hub.explore(q, meta);
    expect(r.provider).toBe('p2');

    const e1 = fixed('empty', 'e1');
    const e2 = fixed('ok', 'e2');
    const s2 = setup([e1, e2]);
    const r2 = await s2.hub.explore(q, meta);
    expect(r2.provider).toBe('e1');
    expect(e2.calls).toBe(0);
  });

  it('refuses calls once the account has no spendable credits', async () => {
    const p = fixed('ok');
    const c = testConfig({ budget: { monthlyCredits: 0 } });
    c.providers.order.explore = ['p1'];
    const store = new Store();
    const hub = new ProviderHub([p], c, store, new Budget(c, store), () => '2026-12-11T12:00:00.000Z');
    const r = await hub.explore(q, meta);
    expect(r.skipped).toBe('budget');
    expect(p.calls).toBe(0);
  });
});
