// One discovery cycle, broad to narrow:
//   rebalance budget → Stage 1 broad discovery → gap detection/recovery →
//   Stage 2 filtering → gateway promotion → Stage 3 detail (promoted only) →
//   Stage 4 total-trip comparison, scoring, notification.

import type { BucketId, RegionId, UserPrefs } from '../shared/types';
import { Budget, periodBounds, type BucketStats } from './budget/allocator';
import type { Config } from './config/load';
import { detectAndRecover } from './coverage/gaps';
import { yieldLookup } from './coverage/metrics';
import { isExceptional } from './funnel/baseline';
import { promoteGateways } from './funnel/gateways';
import { enabledAirports, planStage1, runStage1, toObservation } from './funnel/stage1';
import { runStage2 } from './funnel/stage2';
import { runStage3 } from './funnel/stage3';
import { ProviderHub } from './providers/hub';
import type { FlightProvider } from './providers/types';
import { periodOf, type CandidateRow, type Store } from './store/db';

export interface CycleSummary {
  at: string;
  stage1: { queries: number; credits: number; observations: number; statuses: Record<string, number> };
  stage2: { promoted: number; rejected: number };
  stage3: { detailed: number; credits: number; failed: number };
  deals: { total: number; exceptional: number };
  gatewaysPromoted: string[];
  reallocations: number;
  gaps: { decisions: number; actions: number };
}

export class Discovery {
  readonly budget: Budget;
  readonly hub: ProviderHub;

  constructor(
    readonly cfg: Config,
    readonly store: Store,
    providers: FlightProvider[],
    readonly clock: () => string = () => new Date().toISOString(),
  ) {
    this.budget = new Budget(cfg, store);
    this.hub = new ProviderHub(providers, cfg, store, this.budget, clock);
    store.ensureSeedGateways(cfg.gateways);
  }

  prefs(): UserPrefs {
    return this.store.prefs(this.cfg.defaultPrefs);
  }

  bucketStats(now: string): Record<BucketId, BucketStats> {
    const spent = this.budget.spent(now);
    const rows = this.store.db.prepare(
      `SELECT c.bucket, COUNT(*) n FROM deals d JOIN candidates c ON c.id = d.candidate_id WHERE d.exceptional = 1 AND substr(d.created_at, 1, 7) = ? GROUP BY c.bucket`,
    ).all(periodOf(now)) as { bucket: BucketId; n: number }[];
    const ex = Object.fromEntries(rows.map((r) => [r.bucket, r.n]));
    return {
      br_europe: { credits: spent.br_europe, exceptional: ex.br_europe ?? 0 },
      br_domestic: { credits: spent.br_domestic, exceptional: ex.br_domestic ?? 0 },
      other_intl: { credits: spent.other_intl, exceptional: ex.other_intl ?? 0 },
    };
  }

  async runCycle(): Promise<CycleSummary> {
    const cfg = this.cfg;
    const start = this.clock();
    const prefs = this.prefs();

    // Budget: rebalance once enough of the period has passed to judge performance.
    const reallocs = periodBounds(start).elapsed > 0.05 ? this.budget.rebalance(start, this.bucketStats(start), prefs) : [];

    // Stage 1.
    const lookback = new Date(Date.parse(start) - 30 * 864e5).toISOString();
    const pausedSet = new Set(this.store.gaps().filter((g) => g.status === 'paused').map((g) => `${g.airport}|${g.region}`));
    const plan = planStage1(cfg, start, yieldLookup(cfg, this.store, lookback), (o, r) => pausedSet.has(`${o}|${r}`));
    const s1 = await runStage1(cfg, this.store, this.hub, this.budget, plan, start);

    // Coverage gaps: an empty response is a coverage signal, never "no flights".
    const gaps = await detectAndRecover(cfg, this.store, this.hub, this.clock());

    // Stage 2 (no credits).
    const monitored = new Set(this.store.gateways().map((g) => g.code));
    const s2 = runStage2(cfg, this.store, [...s1.observations, ...gaps.recovered], prefs, start, this.clock(), monitored);
    const promotedGateways = promoteGateways(cfg, this.store, this.clock());

    // Stage 3 + 4, only for promoted candidates.
    let detailed = 0;
    let failed = 0;
    let s3credits = 0;
    let exceptional = 0;
    for (const c of s2.promoted) {
      const r = await this.detail(c, prefs);
      s3credits += r.credits;
      if (r.ok) { detailed++; if (r.exceptional) exceptional++; } else failed++;
    }

    return {
      at: start,
      stage1: { queries: s1.queries, credits: s1.credits, observations: s1.observations.length, statuses: s1.statuses },
      stage2: { promoted: s2.promoted.length, rejected: s2.rejected.length },
      stage3: { detailed, credits: s3credits, failed },
      deals: { total: detailed, exceptional },
      gatewaysPromoted: promotedGateways,
      reallocations: reallocs.length,
      gaps: { decisions: gaps.decisions, actions: gaps.actions },
    };
  }

  /**
   * "Try another source" from the feed's empty state: one explore query for the
   * user's scope on a provider other than the one that came back empty, paid from
   * the capped recovery pool. Results go through Stage 2 and 3 like any other.
   */
  async retryScope(region: RegionId, airports: string[] | 'any') {
    const now = this.clock();
    const def = this.cfg.regions.find((r) => r.id === region)!;
    const origins = (airports === 'any' ? enabledAirports(this.cfg) : airports).slice(0, this.cfg.funnel.exploreDepartureGroupSize);
    const since = new Date(Date.parse(now) - 7 * 864e5).toISOString();
    const last = this.store.searches(since).filter((s) => s.stage === 'stage1' && s.region === region && !s.cached).pop();
    const q = { origins, arrivalArea: def.kgmid, month: 0, tripType: this.cfg.discoveryTripType, travelDuration: this.cfg.exploreTravelDuration, currency: this.cfg.currency };
    const res = await this.hub.explore(q, { stage: 'recovery', origins, region, windowMonths: 6, account: 'recovery', exclude: last ? [last.provider] : [] });
    const obs = res.items.map((f) => toObservation(this.cfg, f, { engine: 'explore', region }, res.provider ?? 'unknown', this.cfg.discoveryTripType, now)).filter((o) => o !== null);
    this.store.addObservations(obs);
    const s2 = runStage2(this.cfg, this.store, obs, this.prefs(), now, this.clock(), new Set(this.store.gateways().map((g) => g.code)));
    let deals = 0;
    for (const c of s2.promoted) if ((await this.detail(c, this.prefs())).ok) deals++;
    return { status: res.skipped === 'budget' ? 'budget' : res.status, provider: res.provider, deals };
  }

  /** Stage 3 + Stage 4 for one promoted candidate. */
  async detail(c: CandidateRow, prefs: UserPrefs, recheck = false) {
    const now = this.clock();
    const r = await runStage3(this.cfg, this.store, this.hub, c, prefs, now, { recheck });
    if (!r.comparison) {
      this.store.setCandidateStatus(c.id, 'failed', `stage 3: conventional search ${r.conventionalStatus}`, now);
      return { ok: false as const, credits: r.credits, status: r.conventionalStatus };
    }
    const comp = r.comparison;
    const best = comp.strategies.find((s) => s.best) ?? comp.strategies[0];
    const conv = comp.strategies.find((s) => s.kind === 'conventional');
    // Compare like with like: the baseline is a fare; add the conventional option's non-fare costs.
    const extras = conv ? conv.total - conv.costs.filter((x) => x.kind === 'fare').reduce((s, x) => s + x.amount, 0) : 0;
    const exceptional = isExceptional(best.total, c.baseline + extras, c.region, c.tripType, this.cfg);
    const existing = this.store.dealByCandidate(c.id);
    this.store.putDeal({
      id: c.id, candidateId: c.id, createdAt: existing?.createdAt ?? now, checkedAt: now, exceptional, bestTotal: best.total,
      conventionalTotal: conv?.total ?? null, baseline: c.baseline, comparison: comp, status: 'live',
    });
    this.store.setCandidateStatus(c.id, 'detailed', null, now);
    // A fresh check supersedes older live deals for the same trip.
    this.store.db.prepare(`UPDATE deals SET status = 'expired' WHERE status = 'live' AND id != ? AND candidate_id IN
      (SELECT id FROM candidates WHERE dest = ? AND window_months = ? AND trip_type = ? AND depart_date = ?)`).run(c.id, c.dest, c.windowMonths, c.tripType, c.departDate);
    if (exceptional && !existing) {
      const pct = Math.round((1 - best.total / (c.baseline + extras)) * 100);
      this.store.notify(now, c.id, `${c.destName} from R$ ${Math.round(best.total).toLocaleString('pt-BR')}`,
        `${pct}% below typical · ${best.path}${best.separateTickets ? ' · separate tickets (self-transfer)' : ''}`);
    }
    return { ok: true as const, credits: r.credits, exceptional, comparison: comp };
  }

  airports() {
    return enabledAirports(this.cfg);
  }
}
