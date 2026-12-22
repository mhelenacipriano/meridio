import { describe, expect, it } from 'vitest';
import { MockProvider } from '../src/server/providers/mock';
import { SerpApiProvider } from '../src/server/providers/serpapi';
import type { HttpGet } from '../src/server/providers/types';
import { makeDiscovery, testConfig } from './helpers';

/** A provider whose process "dies" after a few searches. */
function dying(after: number) {
  const mock = new MockProvider();
  let n = 0;
  for (const name of ['explore', 'deals'] as const) {
    const real = mock[name].bind(mock) as (q: never) => ReturnType<MockProvider['explore']>;
    (mock as unknown as Record<string, unknown>)[name] = (q: never) => {
      if (++n > after) throw new Error('restart');
      return real(q);
    };
  }
  return mock;
}

describe('a run cut short', () => {
  it('keeps the fares of the searches that finished', async () => {
    const { d, store } = makeDiscovery({ providers: [dying(6)] });
    await expect(d.runCycle()).rejects.toThrow('restart');
    expect(store.observationsSince('2000-01-01').length).toBeGreaterThan(0);
  });
});

describe('lost fares', () => {
  it('are restored from cached answers without new searches, then become deals', async () => {
    const { d, store } = makeDiscovery();
    await d.runCycle();
    const fares = store.observationsSince('2000-01-01').length;
    const searches = store.searches('2000-01-01').length;
    // What an interrupted run used to leave behind: cached answers, no fares.
    store.db.exec('DELETE FROM price_observations; DELETE FROM deals; DELETE FROM candidates;');

    const restored = d.restoreFares();
    expect(restored).toBeGreaterThan(0);
    expect(restored).toBeLessThanOrEqual(fares);
    expect(store.searches('2000-01-01')).toHaveLength(searches);
    expect(d.restoreFares()).toBe(0); // nothing is restored twice

    const s = await d.runCycle();
    expect(s.stage2.promoted).toBeGreaterThan(0);
    expect(store.deals('live').length).toBeGreaterThan(0);
  });

  it('are not re-evaluated once they have been', async () => {
    const { d, clock } = makeDiscovery();
    await d.runCycle();
    clock.advanceHours(0.1);
    const s = await d.runCycle();
    expect(s.stage2.promoted).toBe(0);
    expect(s.stage3.credits).toBe(0);
  });
});

describe('discarded results', () => {
  it('say what was missing, with field names only', async () => {
    const http = (async () => ({ status: 200, json: async () => ({ destinations: [{ name: 'Lisbon', country: 'Portugal', destination_airport: { code: 'LIS' } }] }) })) as unknown as HttpGet;
    const p = new SerpApiProvider({ apiKey: 'secret-key', gl: 'br', hl: 'en', timeoutMs: 1000, creditsPerSearch: testConfig().budget.creditsPerSearch, http });
    const r = await p.explore({ origins: ['REC'], month: 0, tripType: 'round_trip', travelDuration: 2, currency: 'BRL' });
    expect(r.message).toBe('discarded, missing price:1 date:1; fields of one: name,country,destination_airport');
  });
});
