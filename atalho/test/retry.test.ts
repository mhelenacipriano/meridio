import { describe, expect, it } from 'vitest';
import { MockProvider } from '../src/server/providers/mock';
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

  it('stop a run after a few in a row, and say why without leaking the key', async () => {
    const { d } = makeDiscovery({ cfg: cfg250(), providers: [new MockProvider({ failAll: true })] });
    const s = await d.runCycle();
    expect(s.stage1.queries).toBe(5);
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
