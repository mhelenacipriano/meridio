// One discovery cycle, broad to narrow:
//   rebalance budget → Stage 1 broad discovery → gap detection/recovery →
//   Stage 2 filtering → gateway promotion → Stage 3 detail (promoted only) →
//   Stage 4 total-trip comparison, scoring, notification.

import { isCachedSource } from '../shared/sources';
import type { BucketId, RegionId, TripType, UserPrefs, WindowMonths } from '../shared/types';
import { Budget, periodBounds, type BucketStats } from './budget/allocator';
import type { Config } from './config/load';
import { detectAndRecover } from './coverage/gaps';
import { yieldLookup } from './coverage/metrics';
import { departsWithin, isExceptional } from './funnel/baseline';
import { promoteGateways, usualFare } from './funnel/gateways';
import { enabledAirports, planStage1, runStage1, toObservation, type Stage1Result } from './funnel/stage1';
import { runStage2, toCandidate } from './funnel/stage2';
import { runStage3 } from './funnel/stage3';
import { ProviderHub } from './providers/hub';
import type { SkyscannerCompare } from './compare/skyscanner';
import { isFresh } from './funnel/gateways';
import type { FlightProvider } from './providers/types';
import { periodOf, type CandidateRow, type DealRow, type ObservationRow, type Store } from './store/db';
import type { FareObservation } from './providers/types';
import { addDays, lasts, type TripLength } from '../shared/dates';

export interface CycleSummary {
  at: string;
  stage1: Omit<Stage1Result, 'observations'> & { observations: number };
  stage2: { promoted: number; rejected: number };
  stage3: { detailed: number; credits: number; failed: number };
  deals: { total: number; exceptional: number };
  gatewaysPromoted: string[];
  reallocations: number;
  gaps: { decisions: number; actions: number };
}

export type CheckFareResult =
  | { state: 'deal'; dealId: string; credits: number }
  | { state: 'unavailable'; message: string };

export interface TripDates { depart: string; ret: string | null }

/** Whether a checked trip leaves from one of the wanted airports and is the wanted length. */
export function answers(d: Discovery, airports: string[] | 'any', length?: TripLength, trip: TripType = d.cfg.discoveryTripType): (deal: DealRow) => boolean {
  return (deal) => {
    const c = d.store.candidate(deal.candidateId);
    const from = (deal.comparison.strategies.find((s) => s.best) ?? deal.comparison.strategies[0])?.legs[0]?.from;
    return !!c && c.tripType === trip && lasts(c, length) && (airports === 'any' || (!!from && airports.includes(from)));
  };
}

export class Discovery {
  readonly budget: Budget;
  readonly hub: ProviderHub;
  private checking = new Map<string, Promise<CheckFareResult>>();
  /** Set when a Skyscanner key is configured. */
  skyscanner: SkyscannerCompare | null = null;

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

  /** Trip types with fares to list: what paid searches cover, plus one-way when a free source can supply it. */
  tripTypes(): ('round_trip' | 'one_way')[] {
    const paid = this.cfg.discoveryTripType;
    return paid === 'round_trip' && this.hub.freeProviders('deals').length ? [paid, 'one_way'] : [paid];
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
    const plan = planStage1(cfg, start, yieldLookup(cfg, this.store, lookback), (o, r) => pausedSet.has(`${o}|${r}`),
      { ownAirports: prefs.homeAirports, freeProviders: this.hub.freeProviders('deals') });
    const s1 = await runStage1(cfg, this.store, this.hub, this.budget, plan, start);

    // Coverage gaps: an empty response is a coverage signal, never "no flights".
    const gaps = await detectAndRecover(cfg, this.store, this.hub, this.clock());

    // Stage 2 (no credits).
    const monitored = new Set(this.store.gateways().map((g) => g.code));
    // One-way fares are only checked when someone asks: none of them may spend searches here.
    const scanned = s1.observations.filter((o) => o.tripType === cfg.discoveryTripType);
    // Nor on fares from the smaller airports, unless the user made one their own.
    const worth = new Set(cfg.brAirports.filter((a) => a.tier !== 'other' || prefs.homeAirports.includes(a.code)).map((a) => a.code));
    const leads = [...scanned, ...gaps.recovered, ...this.unevaluated(start)].filter((o) => !o.origin || worth.has(o.origin));
    const s2 = runStage2(cfg, this.store, leads, prefs, start, this.clock(), monitored);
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
      stage1: { ...s1, observations: s1.observations.length },
      stage2: { promoted: s2.promoted.length, rejected: s2.rejected.length },
      stage3: { detailed, credits: s3credits, failed },
      deals: { total: detailed, exceptional },
      gatewaysPromoted: promotedGateways,
      reallocations: reallocs.length,
      gaps: { decisions: gaps.decisions, actions: gaps.actions },
    };
  }

  /**
   * Saves fares that are in cached answers but not in the fare history (a run
   * cut short by a restart used to lose them). Spends no searches.
   */
  restoreFares(): number {
    const since = new Date(Date.parse(this.clock()) - 7 * 864e5).toISOString();
    const key = (o: ObservationRow) => `${o.provider}|${o.engine}|${o.dest}|${o.origins.join(',')}|${o.departDate}|${o.price}`;
    const have = new Set(this.store.observationsSince(since).map(key));
    const rows: ObservationRow[] = [];
    const trip = this.cfg.discoveryTripType;
    for (const c of this.store.cachedDiscovery(since)) {
      for (const item of c.items as FareObservation[]) {
        // A cached source's fare with no return date was asked for as one-way.
        const oneWay = isCachedSource(c.provider) && !item.returnDate;
        const f = !oneWay && trip === 'round_trip' && !item.returnDate ? { ...item, returnDate: addDays(item.departDate, 7) } : item;
        const row = toObservation(this.cfg, f, c, c.provider, oneWay ? 'one_way' : trip, c.at);
        if (row && !have.has(key(row))) { have.add(key(row)); rows.push(row); }
      }
    }
    this.store.addObservations(rows);
    return rows.length;
  }

  /** Recent fares whose destination Stage 2 has never looked at (restored, or saved by a run cut short). */
  private unevaluated(now: string): ObservationRow[] {
    const since = new Date(Date.parse(now) - 7 * 864e5).toISOString();
    const today = now.slice(0, 10);
    return this.store.observationsSince(since)
      .filter((o) => o.departDate >= today && o.tripType === this.cfg.discoveryTripType && !this.store.hasCandidate(o.dest, o.windowMonths, o.tripType));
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
  /** The cheapest upcoming live deal to a destination, departing inside the window when one is given. */
  liveDealFor(dest: string, window?: WindowMonths, accept: (deal: DealRow) => boolean = () => true): DealRow | null {
    const today = this.clock().slice(0, 10);
    let best: DealRow | null = null;
    for (const deal of this.store.deals('live')) {
      const c = this.store.candidate(deal.candidateId);
      if (!c || c.dest !== dest || c.departDate < today || !departsWithin(c.departDate, this.clock(), this.cfg.windows, window) || !accept(deal)) continue;
      if (!best || deal.bestTotal < best.bestTotal) best = deal;
    }
    return best;
  }

  /**
   * The user asked for the full price of a fare seen in broad discovery (e.g.
   * a "cheapest way into Europe" card). Reuses a live deal when one exists;
   * otherwise runs Stage 3 on the cheapest recent fare to that destination,
   * charged to its bucket like any other detail search. One check per
   * destination at a time.
   */
  checkFare(dest: string, airports: string[] | 'any', window?: WindowMonths, dates?: TripDates, length?: TripLength, trip: TripType = this.cfg.discoveryTripType): Promise<CheckFareResult> {
    const key = `${trip}|${dest}|${window ?? ''}|${airports}|${dates ? `${dates.depart}|${dates.ret}` : `${length?.min ?? ''}-${length?.max ?? ''}`}`;
    const running = this.checking.get(key);
    if (running) return running;
    const p = this.runCheckFare(dest, airports, window, dates, length, trip).finally(() => this.checking.delete(key));
    this.checking.set(key, p);
    return p;
  }

  private async runCheckFare(dest: string, airports: string[] | 'any', window: WindowMonths | undefined, dates: TripDates | undefined, length: TripLength | undefined, trip: TripType): Promise<CheckFareResult> {
    const fits = (o: { origin: string | null; origins: string[] }) => airports === 'any' || airports.some((x) => o.origin === x || (!o.origin && o.origins.includes(x)));
    const sameDates = (t: { departDate: string; returnDate: string | null }) => !dates || (t.departDate === dates.depart && t.returnDate === dates.ret);
    // Exact dates say more than a length does.
    const wanted = dates ? undefined : length;
    const leavesFrom = answers(this, airports, wanted, trip);
    // With exact dates, only a checked trip for those dates will do.
    const existing = dates
      ? this.store.deals('live').find((x) => {
        const c = this.store.candidate(x.candidateId);
        return !!c && c.dest === dest && sameDates(c) && leavesFrom(x);
      })
      : this.liveDealFor(dest, window, leavesFrom);
    if (existing) return { state: 'deal', dealId: existing.id, credits: 0 };
    const now = this.clock();
    const today = now.slice(0, 10);
    const since = new Date(Date.parse(now) - 7 * 864e5).toISOString();
    const seen = this.store.observationsSince(since)
      .filter((o) => o.dest === dest && o.tripType === trip && o.departDate >= today && sameDates(o) && isFresh(o, now)
        && departsWithin(o.departDate, now, this.cfg.windows, window) && fits(o) && lasts(o, wanted));
    if (!seen.length) return { state: 'unavailable', message: 'This fare is no longer in our recent scans. Try another one.' };
    const o = seen.reduce((a, b) => (b.price < a.price ? b : a));
    const prefs = this.prefs();
    const { c } = toCandidate(this.cfg, this.store, o, prefs, new Set(this.store.gateways().map((g) => g.code)), now, now, '|check');
    // With no history of its own, compare with what the list showed, not a configured guess.
    if (trip !== this.cfg.discoveryTripType && c.baselineSource === 'seed') {
      const usual = usualFare(this.cfg, this.store, now, o.region, dest, trip);
      Object.assign(c, { baseline: usual.baseline, baselineSource: 'regional_median' });
    }
    c.status = 'promoted';
    c.reason = 'checked on request';
    this.store.upsertCandidate(c);
    // Price it from where the fare was seen (or, unknown, from the airports asked about).
    const from = o.origin ? [o.origin] : airports === 'any' ? undefined : o.origins.filter((a) => airports.includes(a));
    const r = await this.detail(c, prefs, false, from);
    if (!r.ok) {
      return {
        state: 'unavailable',
        message: r.status === 'error'
          ? "We couldn't check live prices right now (our source isn't answering, or this month's search budget is used up). Try again later."
          : 'The airline no longer offers this fare. Try another one.',
      };
    }
    return { state: 'deal', dealId: this.store.dealByCandidate(c.id)!.id, credits: r.credits };
  }

  async detail(c: CandidateRow, prefs: UserPrefs, recheck = false, from?: string[]) {
    const now = this.clock();
    const r = await runStage3(this.cfg, this.store, this.hub, c, prefs, now, { recheck, from });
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
