// Coverage metrics per departure airport, destination region, provider and
// travel window, computed from the search log, candidates and deals.

import type { PerfRow, RegionId } from '../../shared/types';
import type { Config } from '../config/load';
import type { Store } from '../store/db';

export type Dim = 'airport' | 'region' | 'provider' | 'window';

type Acc = Omit<PerfRow, 'name' | 'dealsPer1k'>;
const empty = (): Acc => ({ searches: 0, credits: 0, results: 0, empty: 0, errors: 0, partial: 0, promoted: 0, deals: 0 });

export function metrics(cfg: Config, store: Store, sinceIso: string, dim: Dim): PerfRow[] {
  const acc = new Map<string, Acc>();
  const get = (k: string) => { let a = acc.get(k); if (!a) acc.set(k, (a = empty())); return a; };
  const regionName = (id: string | null) => cfg.regions.find((r) => r.id === id)?.name ?? 'All regions';
  const label = (w: number | null) => (w ? `${w} month${w > 1 ? 's' : ''}` : 'Any window');

  // Searches. A multi-airport query's counts are split evenly across its airports.
  for (const s of store.searches(sinceIso)) {
    if (s.cached) continue;
    const origins: string[] = String(s.origins).split(',').filter(Boolean);
    const keys = dim === 'airport' ? origins : [dim === 'region' ? regionName(s.region) : dim === 'provider' ? s.provider : label(s.window_months)];
    const w = 1 / keys.length;
    for (const k of keys) {
      const a = get(k);
      a.searches += w;
      a.credits += s.credits * w;
      a.results += s.results * w;
      if (s.status === 'empty') a.empty += w;
      if (s.status === 'error') a.errors += w;
      if (s.status === 'partial') a.partial += w;
    }
  }

  // Promotions and exceptional deals, attributed to the Stage 1 source.
  const cands = store.db.prepare(`SELECT c.*, d.exceptional AS exc FROM candidates c LEFT JOIN deals d ON d.candidate_id = c.id WHERE c.created_at >= ? AND c.status IN ('promoted','detailed','failed')`).all(sinceIso) as Record<string, any>[];
  for (const c of cands) {
    const origins: string[] = c.origin ? [c.origin] : String(c.origins).split(',');
    const keys = dim === 'airport' ? origins : [dim === 'region' ? regionName(c.region) : dim === 'provider' ? c.provider : label(c.window_months)];
    const w = 1 / keys.length;
    for (const k of keys) {
      const a = get(k);
      a.promoted += w;
      if (c.exc) a.deals += w;
    }
  }

  return [...acc.entries()]
    .map(([name, a]) => ({
      name,
      searches: Math.round(a.searches),
      credits: Math.round(a.credits),
      results: Math.round(a.results),
      empty: Math.round(a.empty),
      errors: Math.round(a.errors),
      partial: Math.round(a.partial),
      promoted: Math.round(a.promoted),
      deals: Math.round(a.deals * 10) / 10,
      dealsPer1k: a.credits > 0 ? (a.deals / a.credits) * 1000 : 0,
    }))
    .sort((x, y) => y.credits - x.credits);
}

/**
 * Smoothed yield for (airport, region), relative to the overall yield (1 = average).
 * Used by the Stage 1 planner to spend where deals come from.
 */
export function yieldLookup(cfg: Config, store: Store, sinceIso: string) {
  const byAirport = new Map(metrics(cfg, store, sinceIso, 'airport').map((r) => [r.name, r]));
  const all = metrics(cfg, store, sinceIso, 'region');
  const credits = all.reduce((s, r) => s + r.credits, 0);
  const deals = all.reduce((s, r) => s + r.deals, 0);
  const overall = credits > 0 ? deals / credits : 0;
  const prior = cfg.budget.rebalance.priorCredits / 10;
  return (origin: string, _region: RegionId | null) => {
    if (overall <= 0) return 1;
    const r = byAirport.get(origin);
    const y = ((r?.deals ?? 0) + overall * prior) / ((r?.credits ?? 0) + prior);
    return Math.max(0.5, Math.min(2, y / overall));
  };
}
