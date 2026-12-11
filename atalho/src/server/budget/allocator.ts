// Credit budget: per-bucket allocation, pacing, and dynamic rebalancing.
//
// Discovery credits for the period = monthlyCredits × discoveryShare.
// The recovery pool takes recoveryShare of that off the top (hard cap), and
// the rest is split across buckets by share. Shares start at the configured
// initial split (50/25/25) and are rebalanced by `rebalance()`, which is pure
// and unit-tested; `Budget` persists the result and logs every change.

import type { BucketId, LedgerAccount, UserPrefs } from '../../shared/types';
import type { Config } from '../config/load';
import { periodOf, type Store } from '../store/db';

export interface BucketStats {
  credits: number; // spent this period
  exceptional: number; // exceptional deals found this period
}

export interface RebalanceInput {
  buckets: Config['budget']['buckets'];
  current: Record<BucketId, number>;
  stats: Record<BucketId, BucketStats>;
  /** 0..1 per bucket: how much the user's preferences point at it. */
  preference: Record<BucketId, number>;
  /** Credits available to buckets this period (after the recovery pool). */
  pool: number;
  /** 0..1 of the period elapsed since this period's first spend (0 = nothing spent yet). */
  elapsedFraction: number;
  rules: Config['budget']['rebalance'];
}

export interface Reallocation {
  bucket: BucketId;
  from: number;
  to: number;
  reason: string;
}

const round = (x: number) => Math.round(x * 10000) / 10000;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/**
 * Compute new bucket shares. Factors, multiplied onto each bucket's initial share:
 *  1. performance: (bucket yield / overall yield)^exponent, clamped. Yield is
 *     exceptional deals per credit, smoothed with `priorCredits` of evidence
 *     at the overall yield so small samples don't swing the budget;
 *  2. preference: 1 + boost × preference weight;
 *  3. pacing: a bucket projected to leave credits unused by period end gives up
 *     part of that surplus.
 * Then: clamp to [floor, ceiling] and never below what the bucket already spent,
 * limit each move to maxStep, renormalize, and log every change with its reasons.
 */
export function rebalance(input: RebalanceInput): { shares: Record<BucketId, number>; changes: Reallocation[] } {
  const { buckets, current, stats, preference, pool, elapsedFraction, rules } = input;
  const ids = buckets.map((b) => b.id);
  const totalCredits = ids.reduce((s, id) => s + stats[id].credits, 0);
  const totalDeals = ids.reduce((s, id) => s + stats[id].exceptional, 0);
  const overall = totalCredits > 0 ? totalDeals / totalCredits : 0;

  const reasons: Record<string, string[]> = {};
  const raw: Record<string, number> = {};
  for (const b of buckets) {
    const st = stats[b.id];
    const why: string[] = [];
    let f = 1;
    if (overall > 0 && rules.performanceExponent > 0) {
      const y = (st.exceptional + overall * rules.priorCredits) / (st.credits + rules.priorCredits);
      const perf = Math.min(rules.performanceClamp[1], Math.max(rules.performanceClamp[0], (y / overall) ** rules.performanceExponent));
      if (Math.abs(perf - 1) > 0.01) why.push(`${perf > 1 ? 'higher' : 'lower'} yield: ${(y * 1000).toFixed(2)} vs ${(overall * 1000).toFixed(2)} exceptional deals per 1k credits`);
      f *= perf;
    }
    const pref = 1 + rules.preferenceBoost * (preference[b.id] ?? 0);
    if (pref > 1.001) why.push('matches user preferences');
    f *= pref;

    // Pacing: projected unused credits at period end.
    const allocated = current[b.id] * pool;
    if (elapsedFraction > 0.1 && allocated > 0) {
      const projected = st.credits / elapsedFraction;
      const unused = (allocated - projected) / allocated;
      if (unused > 0.15) {
        const release = 1 - rules.underspendRelease * unused * elapsedFraction;
        why.push(`underspending: on pace to use ${pct(projected / allocated)} of its credits`);
        f *= Math.max(0.5, release);
      }
    }
    raw[b.id] = b.initialShare * f;
    reasons[b.id] = why;
  }

  // Normalize, then clamp to floors/ceilings (and spent) with water-filling.
  const lower: Record<string, number> = {};
  for (const b of buckets) lower[b.id] = Math.max(b.floor, pool > 0 ? stats[b.id].credits / pool : 0);
  const target = clampNormalize(raw, lower, Object.fromEntries(buckets.map((b) => [b.id, b.ceiling])));

  // Limit how far any bucket moves in one step. Scaling the whole move vector keeps
  // the sum at 1 and, since current and target are both within bounds, stays within them.
  const maxMove = Math.max(...ids.map((id) => Math.abs(target[id] - current[id])));
  if (maxMove > rules.maxStep) {
    const k = rules.maxStep / maxMove;
    for (const id of ids) {
      if (Math.abs(target[id] - current[id]) > rules.maxStep) reasons[id].push(`move limited to ${pct(rules.maxStep)} per rebalance`);
      target[id] = current[id] + (target[id] - current[id]) * k;
    }
  }

  const shares = {} as Record<BucketId, number>;
  const changes: Reallocation[] = [];
  for (const b of buckets) {
    const to = round(target[b.id]);
    if (Math.abs(to - current[b.id]) < rules.minChange) {
      shares[b.id] = current[b.id];
      continue;
    }
    shares[b.id] = to;
    const why = reasons[b.id].length ? reasons[b.id] : ['rebalanced to keep shares summing to 100% after other buckets moved'];
    if (to === b.floor) why.push('held at floor');
    if (to === b.ceiling) why.push('held at ceiling');
    changes.push({ bucket: b.id, from: current[b.id], to, reason: why.join('; ') });
  }
  // Rounding residue goes to the largest bucket so shares sum to exactly 1.
  const sum = ids.reduce((s, id) => s + shares[id], 0);
  if (Math.abs(sum - 1) > 1e-9) {
    const big = ids.reduce((a, b) => (shares[a] >= shares[b] ? a : b));
    shares[big] = round(shares[big] + 1 - sum);
  }
  return { shares, changes };
}

/**
 * Scale values to sum 1 while respecting per-key [lo, hi]. Water-filling: each
 * pass pins only the worst violator, then re-spreads the rest proportionally.
 */
export function clampNormalize(v: Record<string, number>, lo: Record<string, number>, hi: Record<string, number>): Record<string, number> {
  const keys = Object.keys(v);
  const fixed: Record<string, number> = {};
  for (let iter = 0; iter <= keys.length; iter++) {
    const free = keys.filter((k) => !(k in fixed));
    const budget = 1 - Object.values(fixed).reduce((s, x) => s + x, 0);
    const sumFree = free.reduce((s, k) => s + v[k], 0) || 1;
    let worst: { k: string; to: number; by: number } | null = null;
    for (const k of free) {
      const x = (v[k] / sumFree) * budget;
      const by = x < lo[k] ? lo[k] - x : x > hi[k] ? x - hi[k] : 0;
      if (by > 1e-12 && (!worst || by > worst.by)) worst = { k, to: x < lo[k] ? lo[k] : hi[k], by };
    }
    if (!worst) {
      const out: Record<string, number> = { ...fixed };
      for (const k of free) out[k] = (v[k] / sumFree) * budget;
      return out;
    }
    fixed[worst.k] = worst.to;
  }
  return fixed;
}

/** How strongly the user's preferences point at each bucket (0..1). */
export function preferenceWeights(prefs: UserPrefs, cfg: Config): Record<BucketId, number> {
  const out: Record<BucketId, number> = { br_europe: 0, br_domestic: 0, other_intl: 0 };
  const regions = prefs.preferredRegions;
  if (!regions.length) return out;
  for (const r of regions) {
    const def = cfg.regions.find((x) => x.id === r);
    if (def) out[def.bucket] += 1 / regions.length;
  }
  return out;
}

export function periodBounds(nowIso: string) {
  const d = new Date(nowIso);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  const days = Math.round((end - start) / 864e5);
  const elapsed = (d.getTime() - start) / (end - start);
  return { period: periodOf(nowIso), days, dayOfPeriod: Math.floor((d.getTime() - start) / 864e5) + 1, elapsed, endIso: new Date(end).toISOString() };
}

/** Persisted budget state for the current billing period. */
export class Budget {
  constructor(private cfg: Config, private store: Store) {}

  discoveryCredits() {
    return this.cfg.budget.monthlyCredits * this.cfg.budget.discoveryShare;
  }
  recoveryCredits() {
    return this.discoveryCredits() * this.cfg.budget.recoveryShare;
  }
  bucketPool() {
    return this.discoveryCredits() - this.recoveryCredits();
  }

  shares(now: string): Record<BucketId, number> {
    const period = periodOf(now);
    const stored = this.store.allocations(period);
    const out = {} as Record<BucketId, number>;
    for (const b of this.cfg.budget.buckets) {
      if (stored[b.id] == null) {
        this.store.setAllocation(period, b.id, b.initialShare, now);
        out[b.id] = b.initialShare;
      } else out[b.id] = stored[b.id]!;
    }
    return out;
  }

  allocated(account: LedgerAccount, now: string): number {
    if (account === 'recovery') return this.recoveryCredits();
    return this.shares(now)[account] * this.bucketPool();
  }

  spent(now: string) {
    return this.store.spentByAccount(periodOf(now));
  }

  remaining(account: LedgerAccount, now: string): number {
    return Math.max(0, this.allocated(account, now) - this.spent(now)[account]);
  }

  /** Spendable now under linear pacing (+ slack). Recovery is capped by its pool only. */
  spendableNow(account: LedgerAccount, now: string): number {
    const alloc = this.allocated(account, now);
    const spent = this.spent(now)[account];
    if (account === 'recovery') return Math.max(0, alloc - spent);
    const { elapsed } = periodBounds(now);
    const paced = alloc * Math.min(1, elapsed + this.cfg.budget.pacingSlack);
    return Math.max(0, paced - spent);
  }

  canSpend(account: LedgerAccount, credits: number, now: string): boolean {
    return this.spendableNow(account, now) >= credits;
  }

  /** Per-cycle allowance: what's spendable now, spread over the cycles left today. */
  cycleAllowance(account: LedgerAccount, now: string): number {
    const { days, dayOfPeriod } = periodBounds(now);
    const cyclesLeft = Math.max(1, (days - dayOfPeriod + 1) * this.cfg.budget.cyclesPerDay);
    const byRemaining = this.remaining(account, now) / cyclesLeft;
    return Math.min(this.spendableNow(account, now), Math.max(byRemaining, this.spendableNow(account, now) / this.cfg.budget.cyclesPerDay));
  }

  /** Share of the period since the first credit was spent in it; underspend is judged from then. */
  activeFraction(now: string): number {
    const { period, days } = periodBounds(now);
    const r = this.store.db.prepare('SELECT MIN(at) AS first FROM search_log WHERE period = ? AND credits > 0').get(period) as { first: string | null };
    if (!r?.first) return 0;
    return Math.max(0, Math.min(1, (Date.parse(now) - Date.parse(r.first)) / (days * 864e5)));
  }

  rebalance(now: string, stats: Record<BucketId, BucketStats>, prefs: UserPrefs): Reallocation[] {
    const period = periodOf(now);
    const current = this.shares(now);
    const { shares, changes } = rebalance({
      buckets: this.cfg.budget.buckets,
      current,
      stats,
      preference: preferenceWeights(prefs, this.cfg),
      pool: this.bucketPool(),
      elapsedFraction: this.activeFraction(now),
      rules: this.cfg.budget.rebalance,
    });
    this.store.tx(() => {
      for (const b of this.cfg.budget.buckets) this.store.setAllocation(period, b.id, shares[b.id], now);
      for (const c of changes) this.store.logReallocation(now, period, c.bucket, c.from, c.to, c.reason);
    });
    return changes;
  }
}
