// Coverage-gap detection and recovery.
//
// An empty response never means "no flights". A combination (airport, region,
// provider, window) becomes a suspected gap after `gapMinStreak` consecutive
// empty/error Stage 1 runs. It's confirmed when other sources show inventory
// for the same region (another provider, other airports, or our own history).
// Recovery, from the capped recovery pool only:
//   1. try an alternative provider for the same query, or
//   2. run a narrower targeted search (airport → a destination known to have fares).
// With no evidence anywhere the combination is paused (saves credits) and re-probed later.

import type { RegionId, WindowMonths } from '../../shared/types';
import type { Config } from '../config/load';
import type { ProviderHub } from '../providers/hub';
import type { GapRow, ObservationRow, Store } from '../store/db';
import { toObservation } from '../funnel/stage1';
import type { FareObservation } from '../providers/types';

export interface ComboRun {
  at: string;
  status: 'ok' | 'partial' | 'empty' | 'error';
}

export interface ComboHistory {
  airport: string;
  region: RegionId;
  provider: string;
  windowMonths: WindowMonths;
  runs: ComboRun[];
}

/** Trailing run of empty/error results. */
export function trailingStreak(runs: ComboRun[]): { streak: number; lastOk: string | null } {
  let streak = 0;
  let lastOk: string | null = null;
  for (let i = runs.length - 1; i >= 0; i--) {
    if (runs[i].status === 'empty' || runs[i].status === 'error') streak++;
    else { lastOk = runs[i].at; break; }
  }
  return { streak, lastOk };
}

export function comboKey(c: { airport: string; region: string; provider: string; windowMonths: number }) {
  return `${c.airport}|${c.region}|${c.provider}|${c.windowMonths}`;
}

/** Group Stage 1 explore searches by combination (multi-airport queries count for each airport). */
export function comboHistories(store: Store, sinceIso: string): ComboHistory[] {
  const map = new Map<string, ComboHistory>();
  for (const s of store.searches(sinceIso)) {
    if (s.stage === 'stage3' || s.engine !== 'explore' || s.cached || !s.region) continue;
    for (const airport of String(s.origins).split(',')) {
      const c = { airport, region: s.region as RegionId, provider: s.provider as string, windowMonths: s.window_months as WindowMonths };
      const k = comboKey(c);
      let h = map.get(k);
      if (!h) map.set(k, (h = { ...c, runs: [] }));
      h.runs.push({ at: s.at, status: s.status });
    }
  }
  return [...map.values()];
}

export interface GapDecision {
  gap: GapRow;
  /** What to do now. */
  plan: { kind: 'alternate_provider'; provider: string } | { kind: 'narrow'; dest: string; date: string } | { kind: 'pause' } | { kind: 'none' };
}

/**
 * Pure decision step: given histories and evidence, decide gap status and action.
 * `alternatives(engine)` lists providers that could serve the query.
 */
export function detectGaps(
  cfg: Config,
  histories: ComboHistory[],
  evidence: (h: ComboHistory) => { found: boolean; text: string; narrowTarget: { dest: string; date: string } | null },
  alternatives: string[],
  existing: (key: string) => GapRow | null,
  now: string,
): GapDecision[] {
  const out: GapDecision[] = [];
  const inGap = new Set(histories.filter((h) => trailingStreak(h.runs).streak >= cfg.coverage.gapMinStreak).map((h) => comboKey(h)));
  for (const h of histories) {
    const key = comboKey(h);
    const { streak, lastOk } = trailingStreak(h.runs);
    const prev = existing(key);
    if (streak < cfg.coverage.gapMinStreak) {
      if (prev && prev.status !== 'resolved') {
        out.push({ gap: { ...prev, streak, runs: h.runs.length, lastOkAt: lastOk, status: 'resolved', action: 'Results returned again', updatedAt: now }, plan: { kind: 'none' } });
      }
      continue;
    }
    const ev = evidence(h);
    const base: GapRow = {
      key, airport: h.airport, region: h.region, provider: h.provider, windowMonths: h.windowMonths, streak, runs: h.runs.length,
      lastOkAt: lastOk, status: 'open', evidence: ev.text, action: '', updatedAt: now,
    };
    if (prev?.status === 'paused') {
      const due = Date.parse(prev.updatedAt) + cfg.coverage.pausedReprobeDays * 864e5 <= Date.parse(now);
      if (!due) { out.push({ gap: { ...prev, streak, runs: h.runs.length }, plan: { kind: 'none' } }); continue; }
    }
    const alt = alternatives.find((p) => p !== h.provider && !inGap.has(comboKey({ ...h, provider: p })));
    if (alt) {
      out.push({ gap: { ...base, status: 'recovering', action: `Try ${alt}` }, plan: { kind: 'alternate_provider', provider: alt } });
    } else if (ev.found && ev.narrowTarget) {
      out.push({ gap: { ...base, status: 'recovering', action: `Narrow search: ${h.airport} → ${ev.narrowTarget.dest}` }, plan: { kind: 'narrow', ...ev.narrowTarget } });
    } else {
      out.push({ gap: { ...base, status: 'paused', action: `Paused to save credits; re-probe in ${cfg.coverage.pausedReprobeDays} days` }, plan: { kind: 'pause' } });
    }
  }
  return out;
}

/** Evidence that inventory exists for a combination elsewhere. */
export function evidenceFor(cfg: Config, store: Store, sinceIso: string) {
  const searches = store.searches(sinceIso).filter((s) => !s.cached && s.region && (s.status === 'ok' || s.status === 'partial'));
  const obs = store.observationsSince(sinceIso);
  return (h: ComboHistory) => {
    const otherProv = searches.find((s) => s.region === h.region && s.provider !== h.provider);
    const otherAirports = searches.filter((s) => s.region === h.region && !String(s.origins).split(',').includes(h.airport));
    const ownHistory = obs.filter((o) => o.region === h.region && (o.origin === h.airport || o.origins.includes(h.airport)));
    const target = [...obs.filter((o) => o.region === h.region)].sort((a, b) => a.price - b.price)[0];
    const parts: string[] = [];
    if (otherProv) parts.push(`${otherProv.provider} returns fares for this region`);
    if (otherAirports.length) parts.push(`${new Set(otherAirports.flatMap((s) => String(s.origins).split(','))).size} other airports return fares`);
    if (ownHistory.length) parts.push(`${ownHistory.length} past fares from ${h.airport}`);
    return {
      found: parts.length > 0,
      text: parts.length ? parts.join('; ') : 'no source shows inventory yet; may be a real service gap',
      narrowTarget: target ? { dest: target.dest, date: target.departDate } : null,
    };
  };
}

/** Detect gaps, persist them, and run recovery actions inside the recovery budget. */
export async function detectAndRecover(cfg: Config, store: Store, hub: ProviderHub, now: string) {
  const since = new Date(Date.parse(now) - cfg.coverage.lookbackDays * 864e5).toISOString();
  const histories = comboHistories(store, since);
  const decisions = detectGaps(cfg, histories, evidenceFor(cfg, store, since), hub.providers('explore').map((p) => p.id), (k) => store.gap(k), now);
  let actions = 0;
  const recovered: ObservationRow[] = [];
  for (const d of decisions) {
    store.putGap(d.gap);
    if (d.plan.kind === 'none' || d.plan.kind === 'pause' || actions >= cfg.coverage.maxRecoveryPerCycle) continue;
    const region = cfg.regions.find((r) => r.id === d.gap.region)!;
    const meta = { stage: 'recovery' as const, origins: [d.gap.airport], region: d.gap.region, windowMonths: d.gap.windowMonths, account: 'recovery' as const, fallback: false };
    const res = d.plan.kind === 'alternate_provider'
      ? await hub.explore({ origins: [d.gap.airport], arrivalArea: region.kgmid, month: 0, tripType: cfg.discoveryTripType, travelDuration: cfg.exploreTravelDuration, currency: cfg.currency }, { ...meta, provider: d.plan.provider })
      : await hub.flights({ kind: 'one_way', legs: [{ from: [d.gap.airport], to: [d.plan.dest], date: d.plan.date }], bags: 0, adults: 1, currency: cfg.currency }, { ...meta, dest: d.plan.dest });
    if (res.skipped === 'budget') {
      store.putGap({ ...d.gap, status: 'open', action: `${d.gap.action} (waiting: recovery budget used up)` });
      break;
    }
    actions++;
    const found = res.status === 'ok' || res.status === 'partial';
    if (found && d.plan.kind === 'alternate_provider') {
      const alt = d.plan.provider;
      // Recovered fares feed the normal funnel like any Stage 1 result.
      const rows = (res.items as FareObservation[])
        .map((f) => toObservation(cfg, f, { engine: 'explore', region: d.gap.region }, res.provider ?? alt, cfg.discoveryTripType, now))
        .filter((r) => r !== null);
      store.addObservations(rows);
      recovered.push(...rows);
    }
    store.putGap({ ...d.gap, action: `${d.gap.action} → ${found ? 'found fares' : res.status}`, evidence: found ? `${d.gap.evidence}; recovery search found fares` : d.gap.evidence });
  }
  return { decisions: decisions.length, actions, recovered };
}
