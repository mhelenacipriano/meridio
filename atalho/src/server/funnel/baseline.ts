// Price baselines for anomaly scoring, from the price history we collect.
// Order of preference: the route's own history → regional median for the
// same window → provider "typical/average" price → configured seed.

import type { BaselineSource, RegionId, TripType, WindowMonths } from '../../shared/types';
import type { Config } from '../config/load';
import type { Store } from '../store/db';

export interface Baseline {
  value: number;
  source: BaselineSource;
  samples: number;
}

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface BaselineQuery {
  dest: string;
  origin: string | null;
  region: RegionId;
  windowMonths: WindowMonths;
  tripType: TripType;
  providerTypical: number | null;
}

/**
 * @param beforeIso only history before this instant counts (the current cycle's
 *   own observations must not lower the bar they are measured against).
 */
export function baselineFor(store: Store, cfg: Config, q: BaselineQuery, beforeIso: string): Baseline {
  const since = new Date(Date.parse(beforeIso) - cfg.baselines.lookbackDays * 864e5).toISOString();
  const min = cfg.baselines.minSamples;

  const route = store.routePrices(q.dest, q.tripType, since, beforeIso, q.origin);
  if (route.length >= min) return { value: median(route), source: 'route_history', samples: route.length };

  if (q.providerTypical && q.providerTypical > 0) return { value: q.providerTypical, source: 'provider_typical', samples: 0 };

  const regional = store.regionPrices(q.region, q.tripType, q.windowMonths, since, beforeIso);
  if (regional.length >= min * 3) return { value: median(regional), source: 'regional_median', samples: regional.length };

  const seed = cfg.baselines.seed[q.region] * (q.tripType === 'one_way' ? cfg.baselines.oneWayFactor : 1);
  return { value: seed, source: 'seed', samples: 0 };
}

/** Smallest configured window that contains the departure date. */
export function windowFor(departDate: string, todayIso: string, windows: WindowMonths[]): WindowMonths | null {
  const t = new Date(todayIso);
  const d = new Date(departDate + 'T00:00:00Z');
  const months = (d.getUTCFullYear() - t.getUTCFullYear()) * 12 + (d.getUTCMonth() - t.getUTCMonth()) + (d.getUTCDate() >= t.getUTCDate() ? 0 : -1) + 1;
  const sorted = [...windows].sort((a, b) => a - b);
  return sorted.find((w) => months <= w) ?? null;
}

/** Whether a departure falls inside a "next N months" filter, judged from today. No window means any date. */
export function departsWithin(departDate: string, todayIso: string, windows: WindowMonths[], window?: WindowMonths): boolean {
  if (!window) return true;
  const w = windowFor(departDate, todayIso, windows);
  return w != null && w <= window;
}

export function pctBelow(price: number, baseline: number): number {
  return baseline > 0 ? 1 - price / baseline : 0;
}

/** "Exceptional", as configured: % below baseline, absolute cap, or both. */
export function isExceptional(price: number, baseline: number, region: RegionId, tripType: TripType, cfg: Config): boolean {
  const e = cfg.exceptional;
  const byPct = pctBelow(price, baseline) >= e.minPctBelowBaseline;
  const cap = e.maxPrice[region] * (tripType === 'one_way' ? cfg.baselines.oneWayFactor : 1);
  const byAbs = price <= cap;
  switch (e.mode) {
    case 'pct': return byPct;
    case 'abs': return byAbs;
    case 'either': return byPct || byAbs;
    case 'both': return byPct && byAbs;
  }
}
