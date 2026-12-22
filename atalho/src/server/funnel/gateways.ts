// European gateway intelligence: cheapest entry points into Europe, and
// automatic promotion of frequently cheap airports into the monitored set.

import type { GatewayEntry, WindowMonths } from '../../shared/types';
import type { Config } from '../config/load';
import type { Store } from '../store/db';
import { departsWithin, median } from './baseline';

/**
 * Cheapest current fare per entry airport, compared with that airport's own
 * history and with the regional median for the same origin and window.
 * Considers every European airport seen, not only monitored ones.
 */
export function cheapEntries(cfg: Config, store: Store, now: string, opts: { origins?: string[]; limit?: number; window?: WindowMonths } = {}): GatewayEntry[] {
  const week = new Date(Date.parse(now) - 7 * 864e5).toISOString();
  const twoWeeks = new Date(Date.parse(now) - 14 * 864e5).toISOString();
  const history = new Date(Date.parse(now) - cfg.baselines.lookbackDays * 864e5).toISOString();
  const trip = cfg.discoveryTripType;
  const all = store.observationsSince(history, 'europe').filter((o) => o.tripType === trip);
  const fits = (o: { origin: string | null; origins: string[] }) => !opts.origins || opts.origins.some((x) => o.origin === x || (!o.origin && o.origins.includes(x)));
  const today = now.slice(0, 10);
  // Only fares you can still fly, departing inside the chosen window.
  const current = all.filter((o) => o.observedAt >= week && o.departDate >= today && departsWithin(o.departDate, now, cfg.windows, opts.window) && fits(o));
  if (!current.length) return [];
  const monitored = new Map(store.gateways().map((g) => [g.code, g.source]));
  const regional = median(current.map((o) => o.price));

  const byDest = new Map<string, typeof current[number]>();
  for (const o of current) {
    const cur = byDest.get(o.dest);
    if (!cur || o.price < cur.price) byDest.set(o.dest, o);
  }
  const out: GatewayEntry[] = [];
  for (const [code, o] of byDest) {
    const past = all.filter((x) => x.dest === code && x.observedAt < week).map((x) => x.price);
    const own = past.length >= cfg.baselines.minSamples ? median(past) : regional;
    const lastWeek = all.filter((x) => x.dest === code && x.observedAt >= twoWeeks && x.observedAt < week && fits(x)).map((x) => x.price);
    const source = monitored.get(code);
    out.push({
      code,
      city: o.destName,
      from: o.origin ?? (o.origins.length === 1 ? o.origins[0] : null),
      origins: o.origins,
      price: o.price,
      baseline: Math.round(own),
      pctBelow: 1 - o.price / own,
      deltaVsLastWeek: lastWeek.length ? o.price - Math.min(...lastWeek) : null,
      monitored: source ?? 'unmonitored',
      departDate: o.departDate,
      returnDate: o.returnDate,
      tripType: o.tripType,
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
      WHERE region = 'europe' AND created_at >= ? AND baseline > 0 AND (1 - price / baseline) >= ?
      GROUP BY dest`,
  ).all(since, p.minPctBelow) as { dest: string; dest_name: string; country: string | null; days: number }[];
  const promoted: string[] = [];
  for (const r of rows) {
    if (known.has(r.dest) || r.days < p.minCheapHits) continue;
    store.promoteGateway(r.dest, r.dest_name, r.country, `cheap on ${r.days} days in the last ${p.lookbackDays} (≥${p.minPctBelow * 100}% below baseline)`, now);
    promoted.push(r.dest);
  }
  return promoted;
}
