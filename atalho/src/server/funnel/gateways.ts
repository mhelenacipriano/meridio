// European gateway intelligence: cheapest entry points into Europe, and
// automatic promotion of frequently cheap airports into the monitored set.

import type { FareRow, GatewayEntry, RegionId, TripType, WindowMonths } from '../../shared/types';
import type { Config } from '../config/load';
import type { Store } from '../store/db';
import { CACHED_FARE_HOURS, isCachedSource } from '../../shared/sources';
import { lasts, type TripLength } from '../../shared/dates';
import { departsWithin, median } from './baseline';

type Seen = ReturnType<Store['observationsSince']>[number];

/** A cached source's fare goes stale much sooner than one we searched for. */
export const isFresh = (o: { provider: string; observedAt: string }, now: string) =>
  !isCachedSource(o.provider) || Date.parse(now) - Date.parse(o.observedAt) <= CACHED_FARE_HOURS * 3600e3;

/** `length` narrows what is shown, not what counts as the usual price. */
export interface FareFilters { origins?: string[]; window?: WindowMonths; length?: TripLength; trip?: TripType }

/**
 * Fares to a region seen in the last week that can still be flown and match the
 * filters, and what each destination usually costs: its own older history, else
 * the source's typical price, else the middle of the region's current fares.
 */
function currentFares(cfg: Config, store: Store, now: string, region: RegionId, opts: FareFilters) {
  const week = new Date(Date.parse(now) - 7 * 864e5).toISOString();
  const history = new Date(Date.parse(now) - cfg.baselines.lookbackDays * 864e5).toISOString();
  // Older cached fares are only needed for last week's comparison.
  const cachedSince = new Date(Date.parse(now) - 14 * 864e5).toISOString();
  const all = store.observationsSince(history, region, cachedSince).filter((o) => o.tripType === (opts.trip ?? cfg.discoveryTripType));
  const fits = (o: { origin: string | null; origins: string[] }) => !opts.origins || opts.origins.some((x) => o.origin === x || (!o.origin && o.origins.includes(x)));
  const today = now.slice(0, 10);
  const current = all.filter((o) => o.observedAt >= week && o.departDate >= today && departsWithin(o.departDate, now, cfg.windows, opts.window) && fits(o) && isFresh(o, now));
  // What's usual comes from our own searches; cached leads only stand in when there is nothing else.
  const searched = current.filter((o) => !isCachedSource(o.provider));
  const regional = median((searched.length ? searched : current).map((o) => o.price));

  const past = new Map<string, number[]>();
  const typical = new Map<string, number[]>();
  const push = (m: Map<string, number[]>, k: string, v: number) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  for (const o of all) {
    if (o.observedAt < week && !isCachedSource(o.provider)) push(past, o.dest, o.price);
    if (o.typical && o.typical > 0) push(typical, o.dest, o.typical);
  }
  const usual = (dest: string): { baseline: number; usualSource: FareRow['usualSource'] } => {
    const own = past.get(dest);
    if (own && own.length >= cfg.baselines.minSamples) return { baseline: Math.round(median(own)), usualSource: 'history' };
    const t = typical.get(dest);
    if (t) return { baseline: Math.round(median(t)), usualSource: 'provider' };
    return { baseline: Math.round(regional), usualSource: 'region' };
  };
  return { all, current, fits, week, usual, regional };
}

/** What a destination usually costs, by the same rule the lists use. */
export const usualFare = (cfg: Config, store: Store, now: string, region: RegionId, dest: string, trip: TripType) =>
  currentFares(cfg, store, now, region, { trip }).usual(dest);

const knownFrom = (o: Seen) => o.origin ?? (o.origins.length === 1 ? o.origins[0] : null);
/**
 * A fare we can show: one airport. A search that asks about several airports at
 * once isn't told which the price is for, so it only feeds discovery.
 */
const named = (o: Seen) => !!knownFrom(o);

/** Every distinct fare (destination, departure airport, dates, searched or cached), at the lowest price seen. */
export function listFares(cfg: Config, store: Store, now: string, region: RegionId, opts: FareFilters = {}): Omit<FareRow, 'country' | 'dealId' | 'separateTickets'>[] {
  const { current, usual } = currentFares(cfg, store, now, region, opts);
  const best = new Map<string, Seen>();
  for (const o of current.filter((x) => named(x) && lasts(x, opts.length))) {
    const key = `${o.dest}|${o.departDate}|${o.returnDate}|${knownFrom(o)}${isCachedSource(o.provider) ? '|cached' : ''}`;
    const cur = best.get(key);
    if (!cur || o.price < cur.price || (o.price === cur.price && o.observedAt > cur.observedAt)) best.set(key, o);
  }
  return [...best.entries()]
    .map(([key, o]) => {
      const u = usual(o.dest);
      return {
        key, code: o.dest, city: o.destName, from: knownFrom(o), origins: o.origins, departDate: o.departDate, returnDate: o.returnDate,
        tripType: o.tripType, price: o.price, ...u, pctBelow: 1 - o.price / u.baseline, stops: o.stops, durationMin: o.durationMin,
        seenAt: o.observedAt, cached: isCachedSource(o.provider), link: o.link ?? null,
      };
    })
    .sort((a, b) => a.price - b.price);
}

/**
 * Cheapest current fare per entry airport of a region (Europe unless said
 * otherwise). Considers every airport seen, not only monitored ones.
 */
export function cheapEntries(cfg: Config, store: Store, now: string, opts: FareFilters & { region?: RegionId; limit?: number } = {}): GatewayEntry[] {
  const { all, current, fits, week, usual } = currentFares(cfg, store, now, opts.region ?? 'europe', opts);
  const shown = current.filter((o) => named(o) && lasts(o, opts.length));
  if (!shown.length) return [];
  const twoWeeks = new Date(Date.parse(now) - 14 * 864e5).toISOString();
  const monitored = new Map(store.gateways().map((g) => [g.code, g.source]));

  const byDest = new Map<string, Seen>();
  for (const o of shown) {
    const cur = byDest.get(o.dest);
    if (!cur || o.price < cur.price) byDest.set(o.dest, o);
  }
  const out: GatewayEntry[] = [];
  for (const [code, o] of byDest) {
    const { baseline } = usual(code);
    const lastWeek = all.filter((x) => x.dest === code && x.observedAt >= twoWeeks && x.observedAt < week && named(x) && fits(x) && lasts(x, opts.length)).map((x) => x.price);
    out.push({
      code,
      city: o.destName,
      from: knownFrom(o),
      origins: o.origins,
      price: o.price,
      baseline,
      pctBelow: 1 - o.price / baseline,
      deltaVsLastWeek: lastWeek.length ? o.price - Math.min(...lastWeek) : null,
      monitored: monitored.get(code) ?? 'unmonitored',
      departDate: o.departDate,
      returnDate: o.returnDate,
      tripType: o.tripType,
      cached: isCachedSource(o.provider),
      link: o.link ?? null,
      dealId: null,
      dealPrice: null,
    });
  }
  return out.sort((a, b) => a.price - b.price).slice(0, opts.limit ?? 5);
}

/** An entry is "unexpectedly cheap" when well below its own history or the regional median. */
export function isUnexpectedlyCheap(cfg: Config, e: GatewayEntry, regionalMedian: number): boolean {
  return e.pctBelow >= cfg.cheapEntry.minPctBelowOwnBaseline || 1 - e.price / regionalMedian >= cfg.cheapEntry.minPctBelowRegionalMedian;
}

/**
 * Promote unlisted European airports that keep showing up cheap. "Cheap" uses
 * Stage 2's own scoring (candidates rows), counted once per day.
 */
export function promoteGateways(cfg: Config, store: Store, now: string): string[] {
  const p = cfg.gatewayPromotion;
  const since = new Date(Date.parse(now) - p.lookbackDays * 864e5).toISOString();
  const known = new Set(store.gateways().map((g) => g.code));
  const rows = store.db.prepare(
    `SELECT dest, dest_name, country, COUNT(DISTINCT substr(created_at, 1, 10)) AS days
       FROM candidates
      WHERE region = 'europe' AND trip_type = ? AND created_at >= ? AND baseline > 0 AND (1 - price / baseline) >= ?
      GROUP BY dest`,
  ).all(cfg.discoveryTripType, since, p.minPctBelow) as { dest: string; dest_name: string; country: string | null; days: number }[];
  const promoted: string[] = [];
  for (const r of rows) {
    if (known.has(r.dest) || r.days < p.minCheapHits) continue;
    store.promoteGateway(r.dest, r.dest_name, r.country, `cheap on ${r.days} days in the last ${p.lookbackDays} (≥${p.minPctBelow * 100}% below baseline)`, now);
    promoted.push(r.dest);
  }
  return promoted;
}
