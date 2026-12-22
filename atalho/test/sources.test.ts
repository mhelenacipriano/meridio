import { describe, expect, it } from 'vitest';
import { parse, SkyscannerCompare } from '../src/server/compare/skyscanner';
import { departureGroups, planStage1 } from '../src/server/funnel/stage1';
import { TravelpayoutsProvider } from '../src/server/providers/travelpayouts';
import type { HttpGet } from '../src/server/providers/types';
import { Store } from '../src/server/store/db';
import { feed } from '../src/server/views';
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
    const free = aviasales([ticket, { ...ticket, origin_airport: 'CGH' }]);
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
    expect(rows.every((o) => o.origin === 'REC' && o.link)).toBe(true); // CGH isn't one of our airports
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
