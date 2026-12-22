import { describe, expect, it } from 'vitest';
import { merge } from '../src/server/config/load';
import { testConfig } from './helpers';

describe('config', () => {
  it('merges keyed arrays by code, so one airport can be changed without restating the rest', () => {
    const base = testConfig();
    const cfg = testConfig({ brAirports: [{ code: 'NAT', enabled: false }] });
    expect(cfg.brAirports.length).toBe(base.brAirports.length);
    const nat = cfg.brAirports.find((a) => a.code === 'NAT')!;
    expect(nat.enabled).toBe(false);
    expect(nat.city).toBe(base.brAirports.find((a) => a.code === 'NAT')!.city);
    expect(cfg.brAirports.find((a) => a.code === 'GRU')!.enabled).toBe(true);
  });

  it('appends new keyed entries and replaces plain arrays', () => {
    expect(merge([{ id: 'a', v: 1 }], [{ id: 'b', v: 2 }])).toEqual([{ id: 'a', v: 1 }, { id: 'b', v: 2 }]);
    expect(merge({ xs: [1, 2, 3] }, { xs: [9] })).toEqual({ xs: [9] });
  });

  it('rejects a monthly credit budget that is not a positive number', () => {
    const prev = process.env.ATALHO_MONTHLY_CREDITS;
    try {
      process.env.ATALHO_MONTHLY_CREDITS = 'your-plan-searches';
      expect(() => testConfig()).toThrow(/positive number.*your-plan-searches/);
      process.env.ATALHO_MONTHLY_CREDITS = '250';
      expect(testConfig().budget.monthlyCredits).toBe(250);
    } finally {
      if (prev === undefined) delete process.env.ATALHO_MONTHLY_CREDITS; else process.env.ATALHO_MONTHLY_CREDITS = prev;
    }
    expect(() => testConfig({ budget: { monthlyCredits: 0 } })).toThrow(/positive number/);
  });

  it('rejects bucket shares that do not sum to 1', () => {
    expect(() => testConfig({ budget: { buckets: [{ id: 'br_europe', initialShare: 0.6 }] } })).toThrow(/sum/i);
  });
});
