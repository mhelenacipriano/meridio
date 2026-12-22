// Stage 1 — broad discovery (cheap, wide).
//   • google_travel_explore per departure group × region × month slice
//     (one month=0 query covers the next six months, i.e. the 1/3/6 windows;
//     months 7–12 are separate slices for the 9/12 windows)
//   • google_flights_deals per departure airport (price-anomaly discovery)
// Queries are ranked by expected value and run until each bucket's cycle
// allowance is used. Fresh cached queries are skipped: no repeat spending.

import type { BucketId, LedgerAccount, RegionId, TripType, WindowMonths } from '../../shared/types';
import { countryIso } from '../../shared/countries';
import type { Budget } from '../budget/allocator';
import type { Config } from '../config/load';
import type { RegionDef } from '../config/defaults';
import type { ProviderHub } from '../providers/hub';
import { ProviderHub as Hub } from '../providers/hub';
import type { DealsQuery, ExploreQuery, FareObservation } from '../providers/types';
import type { ObservationRow, Store } from '../store/db';
import { windowFor } from './baseline';

export interface PlannedQuery {
  engine: 'explore' | 'deals';
  bucket: BucketId;
  region: RegionId | null;
  origins: string[];
  windows: WindowMonths[];
  query: ExploreQuery | DealsQuery;
  score: number;
}

export interface YieldLookup {
  /** Smoothed exceptional deals per credit for (airport, region); 1 = average. */
  (origin: string, region: RegionId | null): number;
}

export function regionOfCountry(cfg: Config, iso: string | null): RegionDef | null {
  if (!iso) return null;
  return cfg.regions.find((r) => r.countries.includes(iso)) ?? null;
}

export function enabledAirports(cfg: Config): string[] {
  return cfg.brAirports.filter((a) => a.enabled).map((a) => a.code);
}

/** Split airports into explore groups, mixing hubs and regionals so every group has coverage. */
export function departureGroups(cfg: Config): string[][] {
  const hubs = cfg.brAirports.filter((a) => a.enabled && a.tier === 'hub').map((a) => a.code);
  const regional = cfg.brAirports.filter((a) => a.enabled && a.tier === 'regional').map((a) => a.code);
  const size = Math.max(1, cfg.funnel.exploreDepartureGroupSize);
  const n = Math.ceil((hubs.length + regional.length) / size);
  const groups: string[][] = Array.from({ length: n }, () => []);
  [...hubs, ...regional].forEach((code, i) => groups[i % n].push(code));
  return groups.filter((g) => g.length);
}

/** Calendar month numbers 7..12 months ahead, tagged with the window they serve. */
export function farMonths(todayIso: string): { month: number; window: WindowMonths }[] {
  const m0 = new Date(todayIso).getUTCMonth(); // 0-based
  const out: { month: number; window: WindowMonths }[] = [];
  for (let ahead = 7; ahead <= 12; ahead++) out.push({ month: ((m0 + ahead) % 12) + 1, window: ahead <= 9 ? 9 : 12 });
  return out;
}

export function planStage1(cfg: Config, todayIso: string, yieldOf: YieldLookup, paused: (origin: string, region: RegionId) => boolean): PlannedQuery[] {
  const plan: PlannedQuery[] = [];
  const trip = cfg.discoveryTripType;
  const groups = departureGroups(cfg);
  const windows = new Set(cfg.windows);
  const near = cfg.windows.filter((w) => w <= 6);
  const far = farMonths(todayIso).filter((f) => windows.has(f.window));

  for (const region of cfg.regions) {
    for (const g of groups) {
      const active = g.filter((o) => !paused(o, region.id));
      if (!active.length) continue;
      const y = active.reduce((s, o) => s + yieldOf(o, region.id), 0) / active.length;
      const base = region.priority * y;
      if (near.length) {
        plan.push({
          engine: 'explore', bucket: region.bucket, region: region.id, origins: active, windows: near, score: base * 1.5,
          query: { origins: active, arrivalArea: region.kgmid, month: 0, tripType: trip, travelDuration: cfg.exploreTravelDuration, currency: cfg.currency },
        });
      }
      for (const f of far) {
        plan.push({
          engine: 'explore', bucket: region.bucket, region: region.id, origins: active, windows: [f.window], score: base * (f.window === 9 ? 0.6 : 0.4),
          query: { origins: active, arrivalArea: region.kgmid, month: f.month, tripType: trip, travelDuration: cfg.exploreTravelDuration, currency: cfg.currency },
        });
      }
    }
  }
  for (const a of enabledAirports(cfg)) {
    const y = yieldOf(a, null);
    plan.push({
      engine: 'deals', bucket: 'br_europe', region: null, origins: [a], windows: [...cfg.windows], score: 2.5 * y,
      query: { origin: a, tripType: trip, currency: cfg.currency },
    });
  }
  return plan.sort((x, y) => y.score - x.score);
}

export interface Stage1Result {
  observations: ObservationRow[];
  queries: number;
  credits: number;
  statuses: Record<string, number>;
  /** Planned searches not run: asked recently enough, or over this run's budget allowance. */
  skipped: { recent: number; budget: number };
  /** The last provider error of the run, so the log says why searches fail. */
  lastError?: string;
  /** True when the run gave up because every recent search was failing. */
  stoppedAfterErrors?: boolean;
}

/** A provider that fails this many times in a row is down or misconfigured: stop until the next run. */
const MAX_CONSECUTIVE_ERRORS = 5;

/** Run planned Stage 1 queries within each bucket's cycle allowance. */
export async function runStage1(
  cfg: Config,
  store: Store,
  hub: ProviderHub,
  budget: Budget,
  plan: PlannedQuery[],
  now: string,
): Promise<Stage1Result> {
  const allowance: Record<BucketId, number> = {
    br_europe: budget.cycleAllowance('br_europe', now),
    br_domestic: budget.cycleAllowance('br_domestic', now),
    other_intl: budget.cycleAllowance('other_intl', now),
  };
  const shares = budget.shares(now);
  const out: Stage1Result = { observations: [], queries: 0, credits: 0, statuses: {}, skipped: { recent: 0, budget: 0 } };
  let errorsInARow = 0;
  const tripType: TripType = cfg.discoveryTripType;

  for (const p of plan) {
    const cost = cfg.budget.creditsPerSearch[p.engine];
    // Skip anything still fresh in cache: same question, same answer, no new information.
    const provider = hub.providers(p.engine)[0];
    if (!provider) continue;
    const key = Hub.cacheKey(provider.id, p.engine, p.query);
    if (store.getCache(key, cfg.cache.freshnessHours[p.engine], now)) { out.skipped.recent++; continue; }
    // Far-out windows and low-priority regions are re-searched less often.
    const prio = p.region ? cfg.regions.find((r) => r.id === p.region)!.priority : 3;
    const refresh = Math.min(...p.windows.map((w) => cfg.cache.refreshHoursByWindow[w] ?? 12)) * (prio <= 1 ? cfg.cache.lowPriorityRefreshFactor : 1);
    const last = store.lastSearch(key);
    // A failed search told us nothing (and isn't billed), so it doesn't count as asked.
    if (last && last.status !== 'error' && Date.parse(now) - Date.parse(last.at) < refresh * 3600e3) { out.skipped.recent++; continue; }
    if (allowance[p.bucket] < cost) { out.skipped.budget++; continue; }

    // Deals results span every region, so their credits are split by bucket share.
    const account: LedgerAccount | ((items: unknown[], credits: number) => Partial<Record<LedgerAccount, number>>) =
      p.engine === 'deals'
        ? (_items, credits) => ({ br_europe: credits * shares.br_europe, br_domestic: credits * shares.br_domestic, other_intl: credits * shares.other_intl })
        : p.bucket;
    const meta = { stage: 'stage1' as const, origins: p.origins, region: p.region, windowMonths: p.windows.length === 1 ? p.windows[0] : Math.max(...p.windows) as WindowMonths, account, gateAccount: p.bucket };
    const res = p.engine === 'explore' ? await hub.explore(p.query as ExploreQuery, meta) : await hub.deals(p.query as DealsQuery, meta);
    if (res.skipped === 'budget') { allowance[p.bucket] = 0; out.skipped.budget++; continue; }
    out.queries++;
    out.credits += res.credits;
    out.statuses[res.status] = (out.statuses[res.status] ?? 0) + 1;
    if (p.engine === 'deals') {
      for (const b of Object.keys(allowance) as BucketId[]) allowance[b] -= res.credits * shares[b];
    } else allowance[p.bucket] -= res.credits;

    if (res.status === 'error') {
      out.lastError = res.message?.replace(/(api_key=)[^&\s]+/gi, '$1***');
      if (++errorsInARow >= MAX_CONSECUTIVE_ERRORS) { out.stoppedAfterErrors = true; break; }
    } else errorsInARow = 0;

    for (const item of res.items) {
      const row = toObservation(cfg, item, p, res.provider ?? 'unknown', tripType, now);
      if (row) out.observations.push(row);
    }
  }
  store.addObservations(out.observations);
  return out;
}

export function toObservation(cfg: Config, f: FareObservation, p: { engine: 'explore' | 'deals'; region: RegionId | null }, provider: string, tripType: TripType, now: string): ObservationRow | null {
  const iso = f.country ?? countryIso(f.countryName);
  const region = p.region ?? regionOfCountry(cfg, iso)?.id ?? null;
  if (!region) return null;
  const w = windowFor(f.departDate, now, cfg.windows);
  if (!w) return null;
  return {
    observedAt: now, origin: f.origin, origins: f.origins, dest: f.dest, destName: f.destName, country: iso, region,
    windowMonths: w, tripType, departDate: f.departDate, returnDate: f.returnDate, price: f.price, typical: f.typical,
    stops: f.stops, durationMin: f.durationMin, provider, engine: p.engine,
  };
}
