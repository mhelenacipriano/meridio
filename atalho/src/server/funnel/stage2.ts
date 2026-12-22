// Stage 2 — candidate filtering. Costs no API credits.
// Dedupe → baseline → anomaly score → user preferences → per-bucket cap.
// Destinations the user never picked are candidates too (open-destination
// discovery) and get a small ranking bonus, never a filter-out.

import { createHash } from 'node:crypto';
import type { BucketId, UserPrefs } from '../../shared/types';
import type { Config } from '../config/load';
import type { CandidateRow, ObservationRow, Store } from '../store/db';
import { baselineFor, pctBelow, type Baseline } from './baseline';

const CONFIDENCE: Record<Baseline['source'], number> = { route_history: 1, provider_typical: 0.9, regional_median: 0.85, seed: 0.75 };

export interface Stage2Result {
  promoted: CandidateRow[];
  rejected: CandidateRow[];
}

export function isUnsolicited(o: Pick<ObservationRow, 'dest' | 'country' | 'region'>, prefs: UserPrefs): boolean {
  if (prefs.preferredDestinations.includes(o.dest)) return false;
  if (o.country && prefs.preferredCountries.includes(o.country)) return false;
  if (prefs.preferredDestinations.length || prefs.preferredCountries.length) return true;
  return !prefs.preferredRegions.includes(o.region);
}

/**
 * Gateway combos (spec §2.2): when an entry airport is unexpectedly cheap, a
 * separate onward ticket may beat flying to a likely final destination directly.
 * Returns synthetic observations (estimated price = gateway fare + onward
 * estimate) for destinations seen this cycle at or above their baseline. These
 * are never stored as price history; Stage 3 confirms them with real searches.
 */
export function gatewayCombos(
  cfg: Config,
  observations: ObservationRow[],
  baselineOf: (o: ObservationRow) => number,
  monitored: Set<string>,
  prefs: UserPrefs,
): (ObservationRow & { via: string })[] {
  const eu = observations.filter((o) => o.region === 'europe');
  if (!eu.length) return [];
  const regional = [...eu.map((o) => o.price)].sort((a, b) => a - b)[eu.length >> 1];
  const cheapGateways = dedupe(eu.filter((o) => monitored.has(o.dest)))
    .filter((g) => pctBelow(g.price, baselineOf(g)) >= cfg.cheapEntry.minPctBelowOwnBaseline || 1 - g.price / regional >= cfg.cheapEntry.minPctBelowRegionalMedian);
  // Likely final destinations: the user's picks first, then destinations that look pricey this cycle.
  const pricey = dedupe(eu).filter((o) => !monitored.has(o.dest) && pctBelow(o.price, baselineOf(o)) < cfg.funnel.promoteMinPctBelow);
  pricey.sort((a, b) => Number(prefs.preferredDestinations.includes(b.dest)) - Number(prefs.preferredDestinations.includes(a.dest)) || b.price - a.price);
  const out: (ObservationRow & { via: string })[] = [];
  for (const g of cheapGateways) {
    const onward = cfg.funnel.onwardEstimate[g.tripType === 'one_way' ? 'one_way' : 'round_trip'];
    for (const t of pricey.filter((t) => t.windowMonths === g.windowMonths && t.tripType === g.tripType).slice(0, cfg.funnel.maxComboTargets)) {
      const est = g.price + onward;
      if (est >= t.price * (1 - cfg.funnel.minExpectedSavingsPct)) continue;
      out.push({ ...t, origin: g.origin, origins: g.origins, price: est, departDate: g.departDate, returnDate: g.returnDate, typical: null, via: g.dest });
    }
  }
  return out;
}

/** Keep the cheapest fare per destination/window/trip type. */
export function dedupe(obs: ObservationRow[]): ObservationRow[] {
  const best = new Map<string, ObservationRow>();
  for (const o of obs) {
    const k = `${o.dest}|${o.windowMonths}|${o.tripType}`;
    const cur = best.get(k);
    if (!cur || o.price < cur.price || (o.price === cur.price && o.origin && !cur.origin)) best.set(k, o);
  }
  return [...best.values()];
}

/**
 * Build a Stage 2 candidate from an observation: baseline, % below it and
 * score. Status starts as 'new'; callers decide promotion. `salt` keeps ids
 * apart for candidates created outside a cycle (e.g. a user's check request).
 */
export function toCandidate(
  cfg: Config,
  store: Store,
  o: ObservationRow,
  prefs: UserPrefs,
  monitored: Set<string>,
  cycleStart: string,
  now: string,
  salt = '',
): { c: CandidateRow; below: number; base: Baseline } {
  const region = cfg.regions.find((r) => r.id === o.region)!;
  const base = baselineFor(store, cfg, { dest: o.dest, origin: o.origin, region: o.region, windowMonths: o.windowMonths, tripType: o.tripType, providerTypical: o.typical }, cycleStart);
  const below = pctBelow(o.price, base.value);
  const unsolicited = isUnsolicited(o, prefs);
  const score = below * CONFIDENCE[base.source] + cfg.funnel.regionPriorityWeight * region.priority + (unsolicited ? cfg.funnel.unsolicitedBonus : 0);
  const id = createHash('sha256').update(`${o.dest}|${o.windowMonths}|${o.tripType}|${o.departDate}|${o.origins.join(',')}|${now}${salt}`).digest('hex').slice(0, 16);
  const c: CandidateRow = {
    id, createdAt: now, updatedAt: now, bucket: region.bucket, origin: o.origin, origins: o.origins, dest: o.dest, destName: o.destName,
    country: o.country, region: o.region, windowMonths: o.windowMonths, tripType: o.tripType, departDate: o.departDate, returnDate: o.returnDate,
    price: o.price, baseline: base.value, baselineSource: base.source, score, unsolicited,
    unlistedGateway: o.region === 'europe' && !monitored.has(o.dest), provider: o.provider, stops: o.stops, durationMin: o.durationMin,
    status: 'new', reason: null,
  };
  return { c, below, base };
}

export function runStage2(
  cfg: Config,
  store: Store,
  observations: ObservationRow[],
  prefs: UserPrefs,
  cycleStart: string,
  now: string,
  monitored: Set<string>,
): Stage2Result {
  const f = cfg.funnel;
  const combos = gatewayCombos(cfg, observations, (o) => baselineFor(store, cfg, { dest: o.dest, origin: o.origin, region: o.region, windowMonths: o.windowMonths, tripType: o.tripType, providerTypical: o.typical }, cycleStart).value, monitored, prefs);
  observations = [...observations, ...combos];
  const dedupeSince = new Date(Date.parse(now) - f.dedupeHours * 3600e3).toISOString();
  const scored: CandidateRow[] = [];
  const comboSaving = new Map<string, number>(); // candidate id → expected saving vs the direct fare
  const direct = new Map(dedupe(observations.filter((o) => !(o as { via?: string }).via)).map((o) => [`${o.dest}|${o.windowMonths}|${o.tripType}`, o.price]));

  for (const o of dedupe(observations)) {
    const { c, below, base } = toCandidate(cfg, store, o, prefs, monitored, cycleStart, now);
    const via = (o as { via?: string }).via;
    if (via) comboSaving.set(c.id, 1 - o.price / (direct.get(`${o.dest}|${o.windowMonths}|${o.tripType}`) ?? o.price));
    if (below < f.promoteMinPctBelow) { c.status = 'rejected'; c.reason = `${(below * 100).toFixed(0)}% below ${base.source} baseline; needs ${(f.promoteMinPctBelow * 100).toFixed(0)}%`; }
    else if (prefs.maxPrice != null && o.price > prefs.maxPrice) { c.status = 'rejected'; c.reason = `above user max price ${prefs.maxPrice}`; }
    else if (store.recentlyPromoted(o.dest, o.windowMonths, dedupeSince)) { c.status = 'rejected'; c.reason = `duplicate: already promoted within ${f.dedupeHours}h`; }
    if (!c.reason && via) c.reason = `gateway combo via ${via} (estimated)`;
    scored.push(c);
  }

  const promoted: CandidateRow[] = [];
  const rejected: CandidateRow[] = scored.filter((c) => c.status === 'rejected');
  const perBucket: Record<BucketId, CandidateRow[]> = { br_europe: [], br_domestic: [], other_intl: [] };
  const comboLane: CandidateRow[] = [];
  for (const c of scored.filter((c) => c.status === 'new')) (comboSaving.has(c.id) ? comboLane : perBucket[c.bucket]).push(c);
  const promotedDest = new Set<string>();
  for (const b of Object.keys(perBucket) as BucketId[]) {
    const list = perBucket[b].sort((x, y) => y.score - x.score);
    const cap = f.maxPromotionsPerBucket[b];
    let rank = 0;
    for (const c of list) {
      if (promotedDest.has(c.dest)) { c.status = 'rejected'; c.reason = 'same destination already promoted this cycle'; rejected.push(c); continue; }
      if (rank < cap) {
        rank++;
        c.status = 'promoted'; c.reason = `${c.reason ? c.reason + '; ' : ''}score ${c.score.toFixed(3)}, rank ${rank} in ${b}`;
        promoted.push(c); promotedDest.add(c.dest);
      } else { c.status = 'rejected'; c.reason = `over per-cycle promotion cap (${cap}) for ${b}`; rejected.push(c); }
    }
  }
  // Gateway combos get their own lane: ranked by expected saving vs flying direct.
  comboLane.sort((x, y) => comboSaving.get(y.id)! - comboSaving.get(x.id)!);
  let comboCount = 0;
  for (const c of comboLane) {
    if (promotedDest.has(c.dest)) { c.status = 'rejected'; c.reason = `${c.reason}; same destination already promoted this cycle`; rejected.push(c); continue; }
    if (comboCount < f.maxComboPromotions) {
      comboCount++;
      c.status = 'promoted'; c.reason = `${c.reason}; expected ${(comboSaving.get(c.id)! * 100).toFixed(0)}% below direct fare`;
      promoted.push(c); promotedDest.add(c.dest);
    } else { c.status = 'rejected'; c.reason = `${c.reason}; over per-cycle combo cap (${f.maxComboPromotions})`; rejected.push(c); }
  }
  store.tx(() => { for (const c of [...promoted, ...rejected]) store.upsertCandidate(c); });
  return { promoted, rejected };
}
