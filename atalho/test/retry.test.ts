import { describe, expect, it } from 'vitest';
import { MockProvider } from '../src/server/providers/mock';
import { SerpApiProvider } from '../src/server/providers/serpapi';
import type { HttpGet } from '../src/server/providers/types';
import { makeDiscovery, testConfig } from './helpers';

const cfg250 = () => testConfig({ budget: { monthlyCredits: 250 } });

describe('failed searches', () => {
  it('are retried on the next run instead of counting as recently searched', async () => {
    const mock = new MockProvider({ failAll: true });
    const { d, clock } = makeDiscovery({ cfg: cfg250(), providers: [mock] });
    const bad = await d.runCycle();
    expect(bad.stage1.queries).toBeGreaterThan(0);
    // The key is fixed and the server restarts a few minutes later.
    (mock as unknown as { opts: { failAll: boolean } }).opts.failAll = false;
    clock.advanceHours(0.1);
    const good = await d.runCycle();
    expect(good.stage1.queries).toBeGreaterThan(0);
    expect(good.stage1.observations).toBeGreaterThan(0);
  });

  it('give up on an engine after a few in a row, and say why without leaking the key', async () => {
    const { d } = makeDiscovery({ cfg: cfg250(), providers: [new MockProvider({ failAll: true })] });
    const s = await d.runCycle();
    expect(s.stage1.queries).toBe(10); // 5 explore + 5 deals
    expect(s.stage1.lastError).toBe('mock outage');
    expect(s.stage1.stoppedAfterErrors).toBe(true);
  });

  it('report how many searches were skipped and why', async () => {
    const { d, clock } = makeDiscovery({ cfg: cfg250() });
    await d.runCycle();
    clock.advanceHours(0.1);
    const again = await d.runCycle();
    expect(again.stage1.skipped.recent).toBeGreaterThan(0);
  });
});

describe('what SerpApi accepts', () => {
  it('only asks explore for the next six months', async () => {
    const mock = new MockProvider();
    const { d } = makeDiscovery({ providers: [mock] });
    await d.runCycle();
    const months = mock.calls.filter((c) => c.engine === 'explore').map((c) => (c.q as { month: number }).month);
    expect(months.length).toBeGreaterThan(0);
    expect(new Set(months)).toEqual(new Set([0]));
  });

  it('gives a round-trip explore fare a return date when SerpApi sends none', async () => {
    const http = (async () => ({ status: 200, json: async () => ({ destinations: [{ name: 'Lisbon', country: 'Portugal', destination_airport: { code: 'LIS' }, start_date: '2027-03-30', flight_price: 3000 }] }) })) as unknown as HttpGet;
    const p = new SerpApiProvider({ apiKey: 'k', gl: 'br', hl: 'en', timeoutMs: 1000, creditsPerSearch: testConfig().budget.creditsPerSearch, http });
    const r = await p.explore({ origins: ['REC'], month: 0, tripType: 'round_trip', travelDuration: 2, currency: 'BRL' });
    expect(r.items[0]).toMatchObject({ departDate: '2027-03-30', returnDate: '2027-04-06' });
  });
});

describe('startup clean-up', () => {
  it('forgets failed searches and the pauses they caused, keeping good ones', async () => {
    const { d, store, clock } = makeDiscovery({ cfg: cfg250(), providers: [new MockProvider({ failAll: true })] });
    for (let i = 0; i < 6; i++) { await d.runCycle(); clock.advanceHours(1); }
    expect(store.gaps().length).toBeGreaterThan(0);
    const since = '2000-01-01';
    expect(store.summary(since).searches['explore error']).toBeGreaterThan(0);
    store.forgetFailedSearches();
    expect(store.gaps()).toHaveLength(0);
    expect(store.summary(since)).toMatchObject({ searches: {}, dropped: 0, fares: 0, liveDeals: 0, pausedGaps: 0 });
  });
});
