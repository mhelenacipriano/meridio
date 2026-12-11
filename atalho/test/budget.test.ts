import { describe, expect, it } from 'vitest';
import { Budget, clampNormalize, rebalance, type RebalanceInput } from '../src/server/budget/allocator';
import { Store } from '../src/server/store/db';
import { testConfig } from './helpers';

const cfg = testConfig();
const initial = { br_europe: 0.5, br_domestic: 0.25, other_intl: 0.25 };
const input = (over: Partial<RebalanceInput> = {}): RebalanceInput => ({
  buckets: cfg.budget.buckets,
  current: { ...initial },
  stats: { br_europe: { credits: 1000, exceptional: 10 }, br_domestic: { credits: 500, exceptional: 5 }, other_intl: { credits: 500, exceptional: 5 } },
  preference: { br_europe: 0, br_domestic: 0, other_intl: 0 },
  pool: 100000,
  elapsedFraction: 0,
  rules: cfg.budget.rebalance,
  ...over,
});
const sum = (s: Record<string, number>) => Object.values(s).reduce((a, b) => a + b, 0);

describe('budget allocation', () => {
  it('starts at the configured 50/25/25 split', () => {
    const b = new Budget(cfg, new Store());
    expect(b.shares('2026-12-11T00:00:00Z')).toEqual(initial);
  });

  it('is configurable', () => {
    const c = testConfig({ budget: { buckets: [
      { id: 'br_europe', name: 'E', initialShare: 0.6, floor: 0.3, ceiling: 0.8 },
      { id: 'br_domestic', name: 'D', initialShare: 0.2, floor: 0.1, ceiling: 0.4 },
      { id: 'other_intl', name: 'O', initialShare: 0.2, floor: 0.1, ceiling: 0.4 },
    ] } });
    expect(new Budget(c, new Store()).shares('2026-12-11T00:00:00Z').br_europe).toBe(0.6);
    expect(() => testConfig({ budget: { buckets: [{ id: 'br_europe', name: 'E', initialShare: 0.9, floor: 0.1, ceiling: 1 }] } })).toThrow(/sum to 1/);
  });

  it('makes no change when performance is even and there are no preferences', () => {
    const r = rebalance(input());
    expect(r.changes).toEqual([]);
    expect(r.shares).toEqual(initial);
  });

  it('moves credits toward the bucket with more exceptional deals per credit, and logs why', () => {
    const r = rebalance(input({ stats: { br_europe: { credits: 1000, exceptional: 40 }, br_domestic: { credits: 1000, exceptional: 2 }, other_intl: { credits: 1000, exceptional: 2 } } }));
    expect(r.shares.br_europe).toBeGreaterThan(0.5);
    expect(r.shares.br_domestic).toBeLessThan(0.25);
    expect(sum(r.shares)).toBeCloseTo(1, 9);
    const e = r.changes.find((c) => c.bucket === 'br_europe')!;
    expect(e.reason).toMatch(/higher yield/);
    expect(r.changes.find((c) => c.bucket === 'br_domestic')!.reason).toMatch(/lower yield/);
  });

  it('limits each move to maxStep', () => {
    const r = rebalance(input({ stats: { br_europe: { credits: 10000, exceptional: 1000 }, br_domestic: { credits: 10000, exceptional: 0 }, other_intl: { credits: 10000, exceptional: 0 } } }));
    for (const id of ['br_europe', 'br_domestic', 'other_intl'] as const) {
      expect(Math.abs(r.shares[id] - initial[id])).toBeLessThanOrEqual(cfg.budget.rebalance.maxStep + 1e-9);
    }
  });

  it('respects floors and ceilings no matter how lopsided performance is', () => {
    let current = { ...initial };
    const stats = { br_europe: { credits: 50000, exceptional: 5000 }, br_domestic: { credits: 50000, exceptional: 0 }, other_intl: { credits: 50000, exceptional: 0 } };
    for (let i = 0; i < 30; i++) current = rebalance(input({ current, stats, pool: 1e9 })).shares;
    const def = Object.fromEntries(cfg.budget.buckets.map((b) => [b.id, b]));
    for (const [id, s] of Object.entries(current)) {
      expect(s).toBeGreaterThanOrEqual(def[id].floor - 1e-9);
      expect(s).toBeLessThanOrEqual(def[id].ceiling + 1e-9);
    }
    expect(current.br_europe).toBeCloseTo(def.br_europe.ceiling, 6);
    expect(sum(current)).toBeCloseTo(1, 9);
  });

  it('weights user preferences', () => {
    const r = rebalance(input({ preference: { br_europe: 1, br_domestic: 0, other_intl: 0 } }));
    expect(r.shares.br_europe).toBeGreaterThan(0.5);
    expect(r.changes.find((c) => c.bucket === 'br_europe')!.reason).toMatch(/preferences/);
  });

  it('releases credits from a bucket on pace to leave them unused (remaining credits and days left)', () => {
    const pool = 100000;
    const r = rebalance(input({
      pool, elapsedFraction: 0.5,
      stats: { br_europe: { credits: 25000, exceptional: 10 }, br_domestic: { credits: 2000, exceptional: 1 }, other_intl: { credits: 12500, exceptional: 5 } },
    }));
    expect(r.shares.br_domestic).toBeLessThan(0.25);
    expect(r.changes.find((c) => c.bucket === 'br_domestic')!.reason).toMatch(/underspending/);
  });

  it('never drops a bucket below what it has already spent', () => {
    const r = rebalance(input({ pool: 10000, stats: { br_europe: { credits: 100, exceptional: 50 }, br_domestic: { credits: 2400, exceptional: 0 }, other_intl: { credits: 100, exceptional: 0 } } }));
    expect(r.shares.br_domestic * 10000).toBeGreaterThanOrEqual(2400 - 1e-6);
  });

  it('clampNormalize sums to 1 within bounds', () => {
    const out = clampNormalize({ a: 10, b: 1, c: 1 }, { a: 0.1, b: 0.2, c: 0.2 }, { a: 0.5, b: 0.6, c: 0.6 });
    expect(sum(out)).toBeCloseTo(1, 9);
    expect(out.a).toBeCloseTo(0.5);
  });

  it('persists reallocations with reasons', () => {
    const store = new Store();
    const b = new Budget(cfg, store);
    const now = '2026-12-20T00:00:00.000Z';
    b.shares(now);
    const changes = b.rebalance(now, { br_europe: { credits: 1000, exceptional: 30 }, br_domestic: { credits: 1000, exceptional: 1 }, other_intl: { credits: 1000, exceptional: 1 } }, cfg.defaultPrefs);
    expect(changes.length).toBeGreaterThan(0);
    const log = store.reallocations('2026-12');
    expect(log.length).toBe(changes.length);
    expect(log.every((l) => l.reason.length > 0)).toBe(true);
  });

  it('caps the recovery pool separately from discovery buckets', () => {
    const b = new Budget(cfg, new Store());
    const now = '2026-12-11T00:00:00Z';
    expect(b.allocated('recovery', now)).toBe(cfg.budget.monthlyCredits * cfg.budget.recoveryShare);
    const buckets = (['br_europe', 'br_domestic', 'other_intl'] as const).reduce((s, id) => s + b.allocated(id, now), 0);
    expect(buckets + b.allocated('recovery', now)).toBeCloseTo(cfg.budget.monthlyCredits);
  });
});
