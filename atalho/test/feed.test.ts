import { addDays } from '../src/shared/dates';
import { describe, expect, it } from 'vitest';
import { feed } from '../src/server/views';
import { makeDiscovery } from './helpers';

const base = { region: 'europe' as const, window: 12 as const, trip: 'round_trip' as const, separateTickets: true };

describe('feed: entry cards and wider-filter hints', () => {
  it('links an entry card to its live deal when there is one', async () => {
    const { d } = makeDiscovery();
    for (let i = 0; i < 2; i++) await d.runCycle();
    const f = feed(d, { ...base, airports: 'any' });
    expect(f.gateways.length).toBeGreaterThan(0);
    for (const g of f.gateways) {
      expect(g.departDate >= d.clock().slice(0, 10), `${g.code} departs ${g.departDate}`).toBe(true);
      expect(g.dealId).toBe(d.liveDealFor(g.code)?.id ?? null);
      expect(g.dealPrice).toBe(d.liveDealFor(g.code)?.bestTotal ?? null);
    }
  });

});

describe('the fares list', () => {
  const now = '2026-12-11T12:00:00.000Z';
  const row = { observedAt: now, origin: 'GRU', origins: ['GRU'], dest: 'LIS', destName: 'Lisbon', country: 'PT', region: 'europe' as const, windowMonths: 3 as const,
    tripType: 'round_trip' as const, departDate: '2027-01-20', returnDate: '2027-01-27', price: 3000, typical: null as number | null, stops: 0, durationMin: 600,
    provider: 'serpapi', engine: 'explore' as const };

  it('lists every fare, each trip once, cheapest first', () => {
    const { d, store } = makeDiscovery();
    store.addObservations([
      row,
      { ...row, price: 2900 },                                               // same trip, seen cheaper
      { ...row, departDate: '2027-02-03', returnDate: '2027-02-10', price: 3500 }, // other dates
      { ...row, origin: null, origins: ['GRU', 'REC'], price: 2900 },          // same fare, airport not named
      { ...row, dest: 'OPO', destName: 'Porto', price: 2500 },
    ]);
    const f = feed(d, { ...base, airports: 'any' });
    expect(f.fares.map((x) => [x.code, x.price, x.from])).toEqual([['OPO', 2500, 'GRU'], ['LIS', 2900, 'GRU'], ['LIS', 3500, 'GRU']]);
    expect(f.fares[0]).toMatchObject({ country: 'Portugal', dealId: null });
    expect(f.updatedAt).toBe(now);
  });

  it('compares a fare with the usual price of its own destination when the source gives one', () => {
    const { d, store } = makeDiscovery();
    store.addObservations([
      { ...row, price: 3000, typical: 5000 },
      { ...row, dest: 'OPO', destName: 'Porto', price: 2800 },
      { ...row, dest: 'MAD', destName: 'Madrid', country: 'ES', price: 3200 },
    ]);
    const fares = feed(d, { ...base, airports: 'any' }).fares;
    expect(fares.find((x) => x.code === 'LIS')).toMatchObject({ baseline: 5000, usualSource: 'provider', pctBelow: 0.4 });
    expect(fares.find((x) => x.code === 'OPO')).toMatchObject({ baseline: 3000, usualSource: 'region' });
  });

  it('follows the airport and When filters', async () => {
    const { d } = makeDiscovery();
    await d.runCycle();
    const all = feed(d, { ...base, airports: 'any' }).fares;
    const narrow = feed(d, { ...base, airports: ['GRU'], window: 3 }).fares;
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow.length).toBeLessThan(all.length);
    for (const x of narrow) {
      expect(x.from ? [x.from] : x.origins).toContain('GRU');
      expect(x.departDate < addDays(d.clock().slice(0, 10), 3 * 31 + 1)).toBe(true);
    }
  });

  it('checks the exact trip on the row, not just the cheapest to that destination', async () => {
    const { d, store } = makeDiscovery();
    store.addObservations([row, { ...row, departDate: '2027-02-03', returnDate: '2027-02-10', price: 3500 }]);
    const r = await d.checkFare('LIS', ['GRU'], 12, { depart: '2027-02-03', ret: '2027-02-10' });
    expect(r.state).toBe('deal');
    if (r.state !== 'deal') return;
    expect(store.candidate(r.dealId)).toMatchObject({ departDate: '2027-02-03', returnDate: '2027-02-10' });
    // The checked trip takes the place of the scanned fare on those dates.
    const lis = feed(d, { ...base, airports: ['GRU'] }).fares.filter((x) => x.code === 'LIS');
    expect(lis.filter((x) => x.departDate === '2027-02-03')).toEqual([expect.objectContaining({ dealId: r.dealId })]);
    expect(lis.filter((x) => x.departDate === '2027-01-20')).toEqual([expect.objectContaining({ dealId: null })]);
  });
});

describe('checkFare', () => {
  it('runs a detailed search for a fare seen in discovery, then reuses the deal', async () => {
    const { d, store } = makeDiscovery();
    await d.runCycle();
    // A European destination seen in Stage 1 that has no live deal yet.
    const seen = [...new Set(store.observationsSince('2000-01-01', 'europe').map((o) => o.dest))];
    const dest = seen.find((x) => !d.liveDealFor(x))!;
    expect(dest).toBeTruthy();

    const first = await d.checkFare(dest, 'any');
    expect(first.state).toBe('deal');
    if (first.state !== 'deal') return;
    expect(first.credits).toBeGreaterThan(0);
    expect(store.deal(first.dealId)).toBeTruthy();
    expect(store.candidate(first.dealId)!.status).toBe('detailed');

    const again = await d.checkFare(dest, 'any');
    expect(again).toEqual({ state: 'deal', dealId: first.dealId, credits: 0 });
  });

  it('runs one check per destination at a time', async () => {
    const { d, store } = makeDiscovery();
    await d.runCycle();
    const dest = [...new Set(store.observationsSince('2000-01-01', 'europe').map((o) => o.dest))].find((x) => !d.liveDealFor(x))!;
    const before = store.searches('2000-01-01').filter((s) => s.stage === 'stage3').length;
    const [a, b] = await Promise.all([d.checkFare(dest, 'any'), d.checkFare(dest, 'any')]);
    expect(a).toEqual(b);
    const after = store.searches('2000-01-01').filter((s) => s.stage === 'stage3');
    const perCandidate = new Set(after.slice(before).map((s) => s.candidate_id));
    expect(perCandidate.size).toBe(1);
  });

  it('says so when the fare is no longer in recent scans', async () => {
    const { d } = makeDiscovery();
    await d.runCycle();
    const r = await d.checkFare('ZZZ', 'any');
    expect(r.state).toBe('unavailable');
  });
});

describe('the entry row and the When filter', () => {
  const inWindow = (date: string, today: string, months: number) => date < addDays(today, months * 31 + 1);

  it('only shows fares departing inside the chosen window', async () => {
    const { d } = makeDiscovery();
    await d.runCycle();
    const today = d.clock().slice(0, 10);
    const one = feed(d, { region: 'europe', airports: 'any', window: 1, trip: 'round_trip', separateTickets: true });
    const year = feed(d, { region: 'europe', airports: 'any', window: 12, trip: 'round_trip', separateTickets: true });
    for (const g of one.gateways) expect(inWindow(g.departDate, today, 1), `${g.code} ${g.departDate}`).toBe(true);
    expect(year.gateways.some((g) => !inWindow(g.departDate, today, 1))).toBe(true);
    for (const g of one.gateways) {
      if (g.dealId) expect(inWindow(d.store.candidate(g.dealId)!.departDate, today, 1)).toBe(true);
    }
  });

  it('checks a fare for the same window as the card', async () => {
    const { d, store } = makeDiscovery();
    await d.runCycle();
    const today = d.clock().slice(0, 10);
    const card = feed(d, { region: 'europe', airports: 'any', window: 3, trip: 'round_trip', separateTickets: true }).gateways[0];
    expect(card).toBeTruthy();
    const r = await d.checkFare(card.code, 'any', 3);
    expect(r.state).toBe('deal');
    if (r.state === 'deal') expect(inWindow(store.candidate(r.dealId)!.departDate, today, 3)).toBe(true);
  });
});

describe('entry cards from a search of several airports', () => {
  it('do not claim a departure airport the source never named', async () => {
    const { d, store } = makeDiscovery();
    const now = d.clock();
    const row = { observedAt: now, dest: 'LIS', destName: 'Lisbon', country: 'PT', region: 'europe' as const, windowMonths: 3 as const, tripType: 'round_trip' as const,
      departDate: '2027-01-20', returnDate: '2027-01-27', typical: null, stops: 0, durationMin: 600, provider: 'serpapi', engine: 'explore' as const };
    store.addObservations([
      { ...row, origin: null, origins: ['GIG', 'REC'], price: 3000 },
      { ...row, dest: 'OPO', destName: 'Porto', origin: 'REC', origins: ['REC'], price: 3100 },
    ]);
    const g = feed(d, { region: 'europe', airports: 'any', window: 12, trip: 'round_trip', separateTickets: true }).gateways;
    expect(g.find((x) => x.code === 'LIS')).toMatchObject({ from: null, origins: ['GIG', 'REC'] });
    expect(g.find((x) => x.code === 'OPO')).toMatchObject({ from: 'REC' });
  });
});

describe('the entry row for every region', () => {
  it('shows the cheapest fares of the selected region only', () => {
    const { d, store } = makeDiscovery();
    const row = { observedAt: d.clock(), origin: 'GRU', origins: ['GRU'], windowMonths: 3 as const, tripType: 'round_trip' as const,
      departDate: '2027-01-20', returnDate: '2027-01-27', typical: null, stops: 0, durationMin: 600, provider: 'serpapi', engine: 'explore' as const };
    store.addObservations([
      { ...row, dest: 'JFK', destName: 'New York', country: 'US', region: 'north_america', price: 3200 },
      { ...row, dest: 'LIS', destName: 'Lisbon', country: 'PT', region: 'europe', price: 3000 },
    ]);
    const at = (region: 'europe' | 'north_america' | 'asia') => feed(d, { ...base, region, airports: 'any' }).gateways.map((g) => g.code);
    expect(at('north_america')).toEqual(['JFK']);
    expect(at('europe')).toEqual(['LIS']);
    expect(at('asia')).toEqual([]);
  });
});
