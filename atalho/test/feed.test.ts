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

  it('counts the extra destinations wider filters would show', async () => {
    const { d } = makeDiscovery();
    for (let i = 0; i < 2; i++) await d.runCycle();
    const narrow = feed(d, { ...base, airports: ['GRU'], window: 3 });
    const anyAirport = feed(d, { ...base, airports: 'any', window: 3 });
    const longer = feed(d, { ...base, airports: ['GRU'], window: 12 });
    expect(narrow.more.anyAirport).toBe(anyAirport.deals.length - narrow.deals.length);
    expect(narrow.more.window12).toBe(longer.deals.length - narrow.deals.length);
    // Nothing to widen: no hints.
    expect(feed(d, { ...base, airports: 'any' }).more).toEqual({ anyAirport: 0, window12: 0 });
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
