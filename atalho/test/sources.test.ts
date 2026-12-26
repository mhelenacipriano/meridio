import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, SkyscannerCompare } from '../src/server/compare/skyscanner';
import { departureGroups, planStage1 } from '../src/server/funnel/stage1';
import { TravelpayoutsProvider } from '../src/server/providers/travelpayouts';
import type { HttpGet } from '../src/server/providers/types';
import { Store, type ObservationRow } from '../src/server/store/db';
import { feed, health } from '../src/server/views';
import { makeDiscovery, testConfig } from './helpers';

const answer = (status: number, body: unknown) => ({ status, json: async () => body });

const PLACES = {
  cities: [{ code: 'LIS', name: 'Lisbon', country_code: 'PT' }, { code: 'PAR', name: 'Paris', country_code: 'FR' }],
  airports: [{ code: 'LIS', city_code: 'LIS', country_code: 'PT', name: 'Portela' }, { code: 'ORY', city_code: 'PAR', country_code: 'FR', name: 'Orly' }],
};
const ticket = {
  origin: 'REC', destination: 'PAR', origin_airport: 'REC', destination_airport: 'ORY', price: 3100, airline: 'TP', flight_number: '12',
  departure_at: '2027-01-20T22:00:00-03:00', return_at: '2027-01-30T10:00:00+01:00', transfers: 1, return_transfers: 2, duration_to: 700,
  link: '/search/REC2001PAR30011?t=abc',
};

function aviasales(data: unknown[], seen: { url: string; headers?: Record<string, string> }[] = []) {
  const http: HttpGet = async (url, _t, headers) => {
    seen.push({ url, headers });
    if (url.includes('/data/en/cities')) return answer(200, PLACES.cities);
    if (url.includes('/data/en/airports')) return answer(200, PLACES.airports);
    return answer(200, { success: true, data });
  };
  return new TravelpayoutsProvider({ token: 'secret-token', market: 'br', timeoutMs: 1000, http });
}
const query = { origin: 'REC', tripType: 'round_trip' as const, currency: 'BRL' };

describe('Aviasales fares', () => {
  it('reads airports, dates, names and the link, and keeps the token out of the address', async () => {
    const seen: { url: string; headers?: Record<string, string> }[] = [];
    const res = await aviasales([ticket], seen).deals(query);
    expect(res).toMatchObject({ status: 'ok', credits: 0 });
    expect(res.items).toEqual([expect.objectContaining({
      origin: 'REC', dest: 'ORY', destName: 'Paris', country: 'FR', departDate: '2027-01-20', returnDate: '2027-01-30', price: 3100, stops: 2,
      link: 'https://www.aviasales.com/search/REC2001PAR30011?t=abc',
    })]);
    expect(seen[0].url).toContain('origin=REC');
    expect(seen[0].url).toContain('currency=brl');
    expect(seen[0].url).not.toContain('secret-token');
    expect(seen[0].headers).toEqual({ 'x-access-token': 'secret-token' });
  });

  it('drops trips that are too short or long, unknown places and links that leave the site', async () => {
    const res = await aviasales([
      { ...ticket, return_at: '2027-01-21T10:00:00Z' },
      { ...ticket, return_at: '2027-04-21T10:00:00Z' },
      { ...ticket, destination_airport: 'XXX', destination: 'XXX' },
      { ...ticket, link: '//evil.example/x' },
    ]).deals(query);
    expect(res.status).toBe('partial');
    expect(res.items.map((i) => i.link)).toEqual([null]);
  });

  it('reports a refused token as an error', async () => {
    const p = new TravelpayoutsProvider({ token: 'x', market: 'br', timeoutMs: 1000, http: async () => answer(401, 'Unauthorized') });
    expect(await p.deals(query)).toMatchObject({ status: 'error', message: 'Aviasales answered HTTP 401' });
  });

  it('adds to discovery without using search credits, and only as a lead to confirm', async () => {
    const free = aviasales([ticket, { ...ticket, origin_airport: 'ZZZ' }]);
    const { d, store, clock } = makeDiscovery();
    const { d: withFree, store: s2 } = makeDiscovery({ clock });
    await d.runCycle();
    const spent = store.searches('2000-01-01').reduce((n, s) => n + Number(s.credits), 0);
    const hub = withFree.hub as unknown as { byId: Map<string, unknown> };
    hub.byId.set(free.id, free);
    await withFree.runCycle();
    expect(s2.searches('2000-01-01').reduce((n, s) => n + Number(s.credits), 0)).toBe(spent);
    const rows = s2.observationsSince('2000-01-01').filter((o) => o.provider === 'travelpayouts');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((o) => o.origin === 'REC' && o.link)).toBe(true); // ZZZ isn't a Brazilian airport
    const fares = feed(withFree, { region: 'europe', airports: ['REC'], window: 12, trip: 'round_trip', separateTickets: true }).fares;
    expect(fares.find((x) => x.code === 'ORY' && !x.dealId)).toMatchObject({ from: 'REC', cached: true, link: expect.stringContaining('aviasales.com') });
  });

  it('are dropped from the list after two days', () => {
    const { d, store, clock } = makeDiscovery();
    const row = { observedAt: clock(), origin: 'REC', origins: ['REC'], dest: 'LIS', destName: 'Lisbon', country: 'PT', region: 'europe' as const, windowMonths: 3 as const,
      tripType: 'round_trip' as const, departDate: '2027-01-20', returnDate: '2027-01-30', price: 3000, typical: null, stops: 0, durationMin: null, engine: 'deals' as const };
    store.addObservations([{ ...row, provider: 'travelpayouts' }, { ...row, provider: 'serpapi', price: 3300 }]);
    const list = () => feed(d, { region: 'europe', airports: 'any', window: 12, trip: 'round_trip', separateTickets: true }).fares.map((x) => [x.price, x.cached]);
    expect(list()).toEqual([[3000, true], [3300, false]]);
    clock.advanceHours(49);
    expect(list()).toEqual([[3300, false]]);
  });
});

describe('naming the departure airport', () => {
  it('explores the user\'s own airports one at a time in Europe only', () => {
    const cfg = testConfig();
    const plan = planStage1(cfg, '2026-12-11T12:00:00Z', () => 1, () => false, { ownAirports: ['REC', 'GIG'] });
    const groups = (region: string) => plan.filter((p) => p.engine === 'explore' && p.region === region).map((p) => p.origins);
    expect(groups('europe').filter((g) => g.length === 1).map((g) => g[0]).sort()).toEqual(['GIG', 'REC']);
    expect(groups('europe').flat().sort()).toEqual(departureGroups(cfg).flat().sort()); // every airport still asked once
    expect(groups('asia')).toEqual(departureGroups(cfg));
  });
});

describe('Skyscanner comparison', () => {
  const trip = { from: 'REC', to: 'LIS', departDate: '2027-01-20', returnDate: '2027-01-30' };
  const body = {
    results: [
      { price: { amount: 3900, currency: 'BRL' }, stop_count: 1 },
      { price: { amount: 3500, currency: 'BRL' }, stop_count: 0, legs: [{ carriers: [{ name: 'TAP' }] }, { carriers: [{ name: 'TAP' }] }], booking_options: [{ agents: [
        { name: 'Agency', price: { amount: 3600 }, link: 'https://www.skyscanner.net/a' },
        { name: 'TAP', is_airline: true, price: { amount: 3500 }, link: 'https://www.skyscanner.net/b' },
        { name: 'Bad', price: { amount: 1 }, link: 'javascript:alert(1)' },
      ] }] },
    ],
  };
  const make = (http: HttpGet, monthlyCalls = 1000) => new SkyscannerCompare(
    { apiKey: 'k', monthlyCalls, cacheHours: 6, currency: 'BRL', market: 'BR', locale: 'pt-BR', http }, new Store(':memory:'), () => '2026-12-11T12:00:00.000Z');

  it('takes the cheapest itinerary and its sellers', () => {
    expect(parse(body, 'BRL', 'now')).toEqual({ state: 'ok', price: 3500, airlines: ['TAP'], stops: 0, fetchedAt: 'now', sellers: [
      { name: 'TAP', price: 3500, link: 'https://www.skyscanner.net/b', airline: true },
      { name: 'Agency', price: 3600, link: 'https://www.skyscanner.net/a', airline: false },
    ] });
    expect(parse({ results: [{ price: { amount: 500, currency: 'USD' } }] }, 'BRL', 'now')).toMatchObject({ state: 'unavailable' });
  });

  it('caches an answer and stops at the monthly limit', async () => {
    let calls = 0;
    const s = make(async () => { calls++; return answer(200, body); }, 1);
    await s.compare(trip);
    await s.compare(trip);
    expect(calls).toBe(1);
    expect(await s.compare({ ...trip, to: 'OPO' })).toEqual({ state: 'unavailable', message: "This month's free Skyscanner lookups are used up." });
    expect(calls).toBe(1);
  });

  it('does not count failed calls against the limit', async () => {
    const s = make(async () => answer(401, { code: 'invalid_api_key' }), 5);
    expect(await s.compare(trip)).toMatchObject({ state: 'unavailable' });
    expect(s.used()).toBe(0);
  });
});

describe('checking the full price of a fare', () => {
  it('prices it from the airport it was seen at, not from a saved one, and keeps it on recheck', async () => {
    const { d, store, clock } = makeDiscovery();
    store.setPrefs({ ...d.prefs(), homeAirports: ['REC', 'GIG'], anyBrazilianAirport: true });
    const row = { observedAt: clock(), dest: 'LIS', destName: 'Lisbon', country: 'PT', region: 'europe' as const, windowMonths: 3 as const,
      tripType: 'round_trip' as const, departDate: '2027-02-10', returnDate: '2027-02-20', price: 3000, typical: null, stops: 0, durationMin: null, engine: 'deals' as const };
    store.addObservations([{ ...row, origin: 'GRU', origins: ['GRU'], provider: 'travelpayouts' }]);
    const dates = { depart: '2027-02-10', ret: '2027-02-20' };
    const departure = (id: string) => store.deal(id)!.comparison.strategies.find((s) => s.kind === 'conventional')!.legs[0].from;

    const res = await d.checkFare('LIS', ['GRU'], undefined, dates);
    expect(res.state).toBe('deal');
    const id = (res as { dealId: string }).dealId;
    expect(departure(id)).toBe('GRU');

    await d.detail(store.candidate(store.deal(id)!.candidateId)!, d.prefs(), true);
    expect(departure(id)).toBe('GRU');

    // A checked trip from GRU doesn't answer for another airport.
    store.addObservations([{ ...row, origin: 'REC', origins: ['REC'], provider: 'serpapi' }]);
    const other = await d.checkFare('LIS', ['REC'], undefined, dates);
    expect((other as { dealId: string }).dealId).not.toBe(id);
    expect(departure((other as { dealId: string }).dealId)).toBe('REC');
  });
});

describe('narrowing by trip length', () => {
  it('filters the list, the cards and the full-price check by nights, without changing what is usual', async () => {
    const { d, store, clock } = makeDiscovery();
    const row = { observedAt: clock(), origin: 'REC', origins: ['REC'], dest: 'LIS', destName: 'Lisbon', country: 'PT', region: 'europe' as const, windowMonths: 3 as const,
      tripType: 'round_trip' as const, departDate: '2027-01-20', typical: null, stops: 0, durationMin: 600, provider: 'serpapi', engine: 'explore' as const };
    store.addObservations([{ ...row, returnDate: '2027-01-27', price: 3000 }, { ...row, returnDate: '2027-02-03', price: 4000 }]);
    const at = (length?: { min?: number; max?: number }) => feed(d, { region: 'europe', airports: 'any', window: 12, trip: 'round_trip', separateTickets: true, length });
    expect(at().fares.map((x) => x.price)).toEqual([3000, 4000]);
    const long = at({ min: 10 });
    expect(long.fares.map((x) => x.price)).toEqual([4000]);
    expect(long.gateways.map((x) => x.price)).toEqual([4000]);
    expect(long.fares[0].baseline).toBe(at().fares[1].baseline);
    expect(at({ max: 7 }).fares.map((x) => x.price)).toEqual([3000]);
    expect(at({ min: 20 }).fares).toEqual([]);

    const res = await d.checkFare('LIS', 'any', undefined, undefined, { min: 10 });
    expect(res.state).toBe('deal');
    expect(store.candidate(store.deal((res as { dealId: string }).dealId)!.candidateId)!.returnDate).toBe('2027-02-03');
    // That checked 14-night trip doesn't answer for a one-week search.
    expect(at({ max: 7 }).gateways[0]).toMatchObject({ price: 3000, dealId: null });
  });
});

describe('one-way fares', () => {
  const free = () => aviasales([ticket, { ...ticket, destination: 'LIS', destination_airport: 'LIS', price: 1900 }]);
  const withFree = () => {
    const made = makeDiscovery();
    const source = free();
    (made.d.hub as unknown as { byId: Map<string, unknown> }).byId.set(source.id, source);
    return made;
  };
  const filters = { region: 'europe' as const, airports: ['REC'], window: 12 as const, separateTickets: true };

  it('has no return date, even if the source sends one', async () => {
    const res = await aviasales([ticket]).deals({ ...query, tripType: 'one_way' });
    expect(res.items).toEqual([expect.objectContaining({ returnDate: null, departDate: '2027-01-20' })]);
  });

  it('are listed apart from round trips and never cost a search by themselves', async () => {
    const { d, store } = withFree();
    await d.runCycle();
    const oneWay = store.observationsSince('2000-01-01').filter((o) => o.tripType === 'one_way');
    expect(oneWay.length).toBeGreaterThan(0);
    expect(oneWay.every((o) => o.provider === 'travelpayouts' && o.returnDate === null)).toBe(true);
    expect(store.db.prepare("SELECT COUNT(*) n FROM candidates WHERE trip_type = 'one_way'").get()).toMatchObject({ n: 0 });
    const out = feed(d, { ...filters, trip: 'one_way' });
    expect(out.notice).toBeNull();
    expect(out.fares.length).toBeGreaterThan(0);
    expect(out.fares.every((f) => f.tripType === 'one_way' && !f.returnDate)).toBe(true);
    expect(feed(d, { ...filters, trip: 'round_trip' }).fares.every((f) => f.tripType === 'round_trip')).toBe(true);
  });

  it('are priced as one-way when someone asks', async () => {
    const { d, store } = withFree();
    await d.runCycle();
    const r = await d.checkFare('ORY', ['REC'], undefined, { depart: '2027-01-20', ret: null }, undefined, 'one_way');
    expect(r.state).toBe('deal');
    const deal = store.deals('live').find((x) => x.id === (r as { dealId: string }).dealId)!;
    expect(store.candidate(deal.candidateId)).toMatchObject({ tripType: 'one_way', returnDate: null });
    expect(deal.comparison.returnDate).toBeUndefined();
  });

  it('are not offered without a source that has them', () => {
    const { d } = makeDiscovery();
    expect(d.tripTypes()).toEqual(['round_trip']);
    expect(feed(d, { ...filters, trip: 'one_way' }).notice).toContain('One-way discovery is off');
  });
});

describe('every Brazilian airport', () => {
  const cfg = testConfig();
  const plan = (own: string[]) => planStage1(cfg, '2026-12-11T12:00:00.000Z', () => 1, () => false, { ownAirports: own, freeProviders: ['travelpayouts'] });
  const paid = (own: string[]) => plan(own).filter((p) => !p.provider).flatMap((p) => p.origins);

  it('can be picked, and the smaller ones cost no searches', () => {
    const codes = cfg.brAirports.map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of ['CGH', 'SDU', 'GYN', 'VIX', 'PIN']) expect(codes).toContain(c);
    expect(paid([])).not.toContain('CGH');
    const free = new Set(plan([]).filter((p) => p.provider).flatMap((p) => p.origins));
    expect(cfg.brAirports.filter((a) => !free.has(a.code))).toEqual([]);
  });

  it('are searched on their own once someone picks them', () => {
    expect(paid(['CGH'])).toContain('CGH');
    expect(paid(['CGH'])).not.toContain('SDU');
  });
});

describe('keeping the fare history small', () => {
  const row = (over: Partial<ObservationRow> = {}): ObservationRow => ({
    observedAt: '2026-12-11T06:00:00.000Z', origin: 'REC', origins: ['REC'], dest: 'ORY', destName: 'Paris', country: 'FR', region: 'europe',
    windowMonths: 3, tripType: 'round_trip', departDate: '2027-01-20', returnDate: '2027-01-30', price: 3100, typical: null, stops: 1,
    durationMin: 700, provider: 'travelpayouts', engine: 'deals', link: null, ...over,
  });

  it('keeps one row a day for a cached fare that repeats', () => {
    const store = new Store(':memory:');
    store.addObservations([row()]);
    store.addObservations([row({ observedAt: '2026-12-11T12:00:00.000Z' })]);
    store.addObservations([row({ observedAt: '2026-12-11T12:00:00.000Z', price: 3000 }), row({ observedAt: '2026-12-12T06:00:00.000Z' })]);
    store.addObservations([row({ returnDate: null, tripType: 'one_way' }), row({ returnDate: null, tripType: 'one_way' })]);
    expect(store.observationsSince('2000-01-01').map((o) => `${o.tripType} ${o.observedAt.slice(8, 13)} ${o.price}`).sort())
      .toEqual(['one_way 11T06 3100', 'round_trip 11T12 3000', 'round_trip 11T12 3100', 'round_trip 12T06 3100']);
  });

  it('leaves old cached rows out of what the lists load, without deleting them', () => {
    const store = new Store(':memory:');
    store.addObservations([row({ observedAt: '2026-11-01T06:00:00.000Z' }), row({ observedAt: '2026-11-01T06:00:00.000Z', provider: 'mock' })]);
    expect(store.observationsSince('2026-10-01', 'europe', '2026-12-01').map((o) => o.provider)).toEqual(['mock']);
    expect(store.observationsSince('2026-10-01')).toHaveLength(2);
  });
});

describe('fares from the smaller airports', () => {
  it('are listed but never cost a paid check unless the airport is yours', async () => {
    const run = async (own: string[]) => {
      const { d, store } = makeDiscovery();
      const source = aviasales([{ ...ticket, origin_airport: 'CGH', price: 300 }]);
      (d.hub as unknown as { byId: Map<string, unknown> }).byId.set(source.id, source);
      store.setPrefs({ ...d.prefs(), homeAirports: own });
      await d.runCycle();
      expect(store.observationsSince('2000-01-01').some((o) => o.origin === 'CGH')).toBe(true);
      return Number((store.db.prepare("SELECT COUNT(*) n FROM candidates WHERE origin = 'CGH'").get() as { n: number }).n);
    };
    expect(await run(['REC'])).toBe(0);
    expect(await run(['CGH'])).toBeGreaterThan(0);
  });
});

describe('price history', () => {
  const row = (over: Partial<ObservationRow> = {}): ObservationRow => ({
    observedAt: '2026-12-11T06:00:00.000Z', origin: 'REC', origins: ['REC'], dest: 'ORY', destName: 'Paris', country: 'FR', region: 'europe',
    windowMonths: 3, tripType: 'round_trip', departDate: '2027-01-20', returnDate: '2027-01-30', price: 3100, typical: null, stops: 1,
    durationMin: 700, provider: 'travelpayouts', engine: 'deals', link: null, ...over,
  });
  const history = (store: Store) => (store.db.prepare('SELECT * FROM fare_history ORDER BY day, trip_type, stay, price').all() as Record<string, unknown>[])
    .map((h) => `${String(h.day).slice(8)} ${h.origin} ${h.travel_month} ${h.stay || '-'} ${h.provider} ${h.price} ${h.depart_date}`);

  const rows = [
    row(),
    row({ price: 2900, departDate: '2027-01-22', returnDate: '2027-02-01', observedAt: '2026-12-11T12:00:00.000Z' }),
    row({ price: 3500, observedAt: '2026-12-11T18:00:00.000Z' }),
    row({ price: 2500, returnDate: '2027-01-24' }),
    row({ price: 1200, returnDate: null, tripType: 'one_way' }),
    row({ price: 4000, provider: 'serpapi', origin: null }),
    row({ price: 100, origin: null, origins: ['REC', 'FOR'] }),
    row({ observedAt: '2026-12-12T06:00:00.000Z' }),
  ];
  const expected = [
    '11 REC 2027-01 1-6 travelpayouts 2500 2027-01-20',
    '11 REC 2027-01 - travelpayouts 1200 2027-01-20',
    '11 REC 2027-01 7-10 travelpayouts 2900 2027-01-22',
    '11 REC 2027-01 7-10 serpapi 4000 2027-01-20',
    '12 REC 2027-01 7-10 travelpayouts 3100 2027-01-20',
  ];

  it('keeps the lowest price a day per route, travel month, stay and source', () => {
    const store = new Store(':memory:');
    for (const r of rows) store.addObservations([r]);
    expect(history(store).sort()).toEqual([...expected].sort());
    expect(store.historySummary()).toEqual({ since: '2026-12-11', days: 2, prices: 5 });
  });

  it('starts with what was already stored when the database is upgraded', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'atalho-')), 'old.db');
    const old = new Store(path);
    old.addObservations(rows);
    old.db.exec('DROP TRIGGER fare_history_record; DROP TABLE fare_history; DELETE FROM schema_migrations WHERE version = 3');
    old.db.close();
    expect(history(new Store(path)).sort()).toEqual([...expected].sort());
  });

  it('forgets demo prices with the rest of the demo data', () => {
    const store = new Store(':memory:');
    store.addObservations([row({ provider: 'mock' }), row()]);
    store.purgeMockData();
    expect(store.historySummary().prices).toBe(1);
  });
});

describe('airports Aviasales has no flights for', () => {
  const refusing = (flightable: boolean) => new TravelpayoutsProvider({
    token: 'x', market: 'br', timeoutMs: 1000,
    http: async (url) => url.includes('/data/en/airports') ? answer(200, [{ code: 'CAF', country_code: 'BR', name: 'Carauari', flightable }])
      : url.includes('/data/en/cities') ? answer(200, []) : answer(400, { success: false }),
  });

  it('count as no fares, so they cannot stop the scan', async () => {
    expect(await refusing(false).deals({ ...query, origin: 'CAF' })).toMatchObject({ status: 'empty', items: [] });
    expect(await refusing(false).deals({ ...query, origin: 'BAZ' })).toMatchObject({ status: 'empty' });
  });

  it('still report a refusal about an airport it does fly from', async () => {
    expect(await refusing(true).deals({ ...query, origin: 'CAF' })).toMatchObject({ status: 'error', message: 'Aviasales answered HTTP 400' });
  });
});

describe('route history in a normal run', () => {
  it('comes with the full-price checks and shows in the health report', async () => {
    const { d } = makeDiscovery();
    await d.runCycle();
    const { routeHistory } = health(d);
    expect(routeHistory.trips).toBeGreaterThan(0);
    expect(routeHistory.prices).toBeGreaterThanOrEqual(30);
  });
});

describe('a card and the trip it opens', () => {
  it('says which trip was checked, and prefers the one the card shows', async () => {
    const { d, store, clock } = makeDiscovery();
    const fare = (price: number, departDate: string, returnDate: string): ObservationRow => ({
      observedAt: clock(), origin: 'REC', origins: ['REC'], dest: 'ORY', destName: 'Paris', country: 'FR', region: 'europe', windowMonths: 3,
      tripType: 'round_trip', departDate, returnDate, price, typical: null, stops: 1, durationMin: 700, provider: 'travelpayouts', engine: 'deals', link: null,
    });
    store.addObservations([fare(900, '2027-01-20', '2027-01-30'), fare(3100, '2027-02-02', '2027-02-12')]);
    const card = () => feed(d, { region: 'europe', airports: ['REC'], window: 12, trip: 'round_trip', separateTickets: true }).gateways.find((g) => g.code === 'ORY')!;
    expect(card()).toMatchObject({ price: 900, departDate: '2027-01-20', dealId: null });

    await d.checkFare('ORY', ['REC'], undefined, { depart: '2027-02-02', ret: '2027-02-12' });
    expect(card().dealTrip).toEqual({ from: 'REC', departDate: '2027-02-02', returnDate: '2027-02-12' });

    const mine = await d.checkFare('ORY', ['REC'], undefined, { depart: '2027-01-20', ret: '2027-01-30' });
    expect(card()).toMatchObject({ dealId: (mine as { dealId: string }).dealId, dealTrip: { departDate: '2027-01-20', returnDate: '2027-01-30' } });
  });
});
