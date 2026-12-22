// Stage 3 — detailed itinerary search (expensive, targeted). Runs ONLY for
// candidates that passed Stages 1–2 (status 'promoted', or 'detailed' for a
// recheck). Builds strategy inputs A (conventional), B (cheap gateway +
// onward), C (domestic positioning) and B+C, within a per-candidate credit cap,
// and only tries B/C when Stage 1 data suggests they can save money.

import { addDays } from '../../shared/dates';
import type { ComparisonOut, LedgerAccount } from '../../shared/types';
import type { Config } from '../config/load';
import { compareStrategies, recommendation, type CompareContext, type StrategyIn, type TicketIn } from '../costing/compare';
import type { ProviderHub } from '../providers/hub';
import type { FlightOption, FlightsQuery } from '../providers/types';
import type { CandidateRow, Store } from '../store/db';
import type { UserPrefs } from '../../shared/types';

export class FunnelGateError extends Error {}

export interface Stage3Outcome {
  comparison: ComparisonOut | null;
  credits: number;
  /** Status of the conventional search: tells "expired" apart from "provider gap". */
  conventionalStatus: string;
}

export function airportInfo(cfg: Config, store: Store) {
  const city = new Map<string, string>();
  const country = new Map<string, string>();
  for (const a of cfg.brAirports) { city.set(a.code, a.city.split('–')[0]); country.set(a.code, 'BR'); }
  for (const g of cfg.gateways) { city.set(g.code, g.city); country.set(g.code, g.country); }
  return {
    cityOf: (c: string) => city.get(c) ?? c,
    countryOf: (c: string) => country.get(c) ?? null,
    learn(code: string, name: string, iso: string | null) {
      if (!city.has(code)) city.set(code, name);
      if (iso && !country.has(code)) country.set(code, iso);
    },
    store,
  };
}

const best = (opts: FlightOption[]) => opts.reduce((a, b) => (b.price < a.price ? b : a));

export async function runStage3(
  cfg: Config,
  store: Store,
  hub: ProviderHub,
  cand: CandidateRow,
  prefs: UserPrefs,
  now: string,
  /** `from`: the airports the user asked to have this trip priced from. */
  opts: { recheck?: boolean; from?: string[] } = {},
): Promise<Stage3Outcome> {
  // Funnel gate: detailed searches are only for candidates Stage 2 promoted.
  const allowed = cand.status === 'promoted' || (opts.recheck && cand.status === 'detailed');
  if (!allowed) throw new FunnelGateError(`candidate ${cand.id} is '${cand.status}'; Stage 3 needs a promoted candidate`);

  const info = airportInfo(cfg, store);
  info.learn(cand.dest, cand.destName, cand.country);
  const roundTrip = cand.tripType === 'round_trip';
  const account: LedgerAccount = cand.bucket;
  let spent = 0;
  const cap = cfg.funnel.maxStage3CreditsPerCandidate;
  const ret = cand.returnDate ?? undefined;

  const search = async (from: string[], to: string[], date: string, returnDate?: string): Promise<TicketIn | null | 'error'> => {
    if (spent + cfg.budget.creditsPerSearch.flights > cap) return null;
    const q: FlightsQuery = {
      kind: roundTrip && returnDate ? 'round_trip' : 'one_way', legs: [{ from, to, date }], returnDate,
      bags: prefs.checkedBags, adults: prefs.passengers, currency: cfg.currency,
    };
    const r = await hub.flights(q, { stage: 'stage3', origins: from, region: cand.region, dest: to.join(','), windowMonths: cand.windowMonths, candidateId: cand.id, account });
    spent += r.credits;
    if (r.status === 'error') return 'error';
    const options = r.items[0]?.options ?? [];
    if (!options.length) return null;
    const o = best(options);
    return { segments: o.segments, price: o.price, provider: r.provider ?? 'unknown', source: 'google_flights', returnDate: q.kind === 'round_trip' ? returnDate : undefined };
  };

  // A — conventional: one ticket to the destination. If the cheapest fare
  // leaves from an airport that isn't one of the user's home airports, A is
  // re-priced from home, and the discovered ticket becomes C's international leg.
  // Not when the user asked for an airport, nor when a recheck finds A already
  // priced from the airport the fare was seen at.
  const candOrigins = cand.origin ? [cand.origin] : cand.origins;
  const homeSet = new Set(prefs.homeAirports);
  const previous = opts.recheck ? store.dealByCandidate(cand.id)?.comparison.strategies.find((s) => s.kind === 'conventional')?.legs[0]?.from : undefined;
  const fixed = opts.from?.length ? opts.from : previous && candOrigins.includes(previous) ? [previous] : null;
  let a = await search(fixed ?? candOrigins, [cand.dest], cand.departDate, ret);
  let discovered: TicketIn | null = null;
  if (!fixed && homeSet.size && a && a !== 'error' && !homeSet.has(a.segments[0].from)) {
    const fromHome = await search(prefs.homeAirports, [cand.dest], cand.departDate, ret);
    // Nothing from home: keep the discovered route so the deal itself isn't lost.
    if (fromHome && fromHome !== 'error') { discovered = a; a = fromHome; }
  }
  const strategies: StrategyIn[] = [];
  if (a && a !== 'error') strategies.push({ kind: 'conventional', tickets: [a] });
  const home = a && a !== 'error' ? a.segments[0].from : cand.origin ?? candOrigins[0];
  const aPrice = a && a !== 'error' ? a.price : cand.price;
  const target = aPrice * (1 - cfg.funnel.minExpectedSavingsPct);
  const sinceWeek = new Date(Date.parse(now) - 7 * 864e5).toISOString();

  // B — cheap gateway + onward, for European destinations.
  let gatewayTickets: { g: string; first: TicketIn; onward: TicketIn }[] = [];
  if (cand.region === 'europe') {
    const monitored = new Set(store.gateways().map((g) => g.code));
    const obs = store.observationsSince(sinceWeek, 'europe')
      .filter((o) => monitored.has(o.dest) && o.dest !== cand.dest && o.tripType === cand.tripType && (o.origin === home || o.origins.includes(home)));
    const cheapest = new Map<string, number>();
    for (const o of obs) cheapest.set(o.dest, Math.min(cheapest.get(o.dest) ?? Infinity, o.price));
    const onwardEstimate = cfg.funnel.onwardEstimate[roundTrip ? 'round_trip' : 'one_way'];
    // Don't send B through a gateway A already connects at (that's just A on two tickets).
    const aHubs = new Set(a && a !== 'error' ? a.segments.slice(0, -1).map((s) => s.to) : []);
    const picks = [...cheapest.entries()]
      .filter(([g, p]) => !aHubs.has(g) && p + onwardEstimate < target)
      .sort((x, y) => x[1] - y[1])
      .slice(0, cfg.funnel.maxGatewaysPerCandidate);
    for (const [g] of picks) {
      const first = await search([home], [g], cand.departDate, ret);
      if (!first || first === 'error') continue;
      if (first.segments.some((s) => s.to === cand.dest)) continue; // ticket 1 already reaches the destination
      const arrival = first.segments[first.segments.length - 1].arrive.slice(0, 10);
      const backDate = ret ? addDays(ret, -1) : undefined;
      const onward = await search([g], [cand.dest], arrival, backDate);
      if (!onward || onward === 'error') continue;
      strategies.push({ kind: 'gateway_onward', tickets: [first, onward] });
      gatewayTickets.push({ g, first, onward });
    }
  }

  // C — domestic positioning: fly home → a cheaper Brazilian departure the day before.
  const positioningOk = new Set(cfg.brAirports.filter((x) => x.enabled && x.positioningOrigin).map((x) => x.code));
  const depObs = store.observationsSince(sinceWeek)
    .filter((o) => o.dest === cand.dest && o.tripType === cand.tripType && o.origin && o.origin !== home && positioningOk.has(o.origin));
  const byOrigin = new Map<string, number>();
  for (const o of depObs) byOrigin.set(o.origin!, Math.min(byOrigin.get(o.origin!) ?? Infinity, o.price));
  // The discovered (cheap) origin is the first positioning option when the user lives elsewhere.
  const discoveredFrom = discovered?.segments[0].from ?? null;
  if (discovered && discoveredFrom !== home) byOrigin.set(discoveredFrom!, discovered.price);
  const domesticEstimate = cfg.funnel.positioningEstimate[roundTrip ? 'round_trip' : 'one_way'];
  const pos = [...byOrigin.entries()]
    .filter(([, p]) => p + domesticEstimate + cfg.costing.overnight.defaultHotel < target)
    .sort((x, y) => (y[0] === discoveredFrom ? 1 : 0) - (x[0] === discoveredFrom ? 1 : 0) || x[1] - y[1])
    .slice(0, cfg.funnel.maxPositioningPerCandidate);
  for (const [p] of pos) {
    const intlDate = cand.departDate;
    const dom = await search([home], [p], addDays(intlDate, -1), ret ? addDays(ret, 1) : undefined);
    if (!dom || dom === 'error') continue;
    const intl = p === discoveredFrom ? discovered : await search([p], [cand.dest], intlDate, ret);
    if (intl && intl !== 'error') strategies.push({ kind: 'positioning', tickets: [dom, intl] });
    // B+C: position, then the cheapest gateway found above, then onward.
    const gt = gatewayTickets[0];
    if (gt) {
      const viaG = await search([p], [gt.g], intlDate, ret);
      if (viaG && viaG !== 'error') strategies.push({ kind: 'positioning_gateway', tickets: [dom, viaG, gt.onward] });
    }
  }

  if (!strategies.length) return { comparison: null, credits: spent, conventionalStatus: a === 'error' ? 'error' : a ? 'ok' : 'empty' };

  const ctx: CompareContext = {
    passengers: prefs.passengers, checkedBags: prefs.checkedBags, valueOfTimePerHour: prefs.valueOfTimePerHour, roundTrip,
    countryOf: info.countryOf, cityOf: info.cityOf, riskTolerance: prefs.riskTolerance, includeSeparateTickets: prefs.includeSeparateTickets,
  };
  const results = compareStrategies(cfg, ctx, strategies);
  const comparison: ComparisonOut = {
    dealId: cand.id,
    destination: { code: cand.dest, city: cand.destName, country: cand.country ?? '' },
    departDate: cand.departDate, returnDate: cand.returnDate ?? undefined, passengers: prefs.passengers, checkedBags: prefs.checkedBags,
    checkedAt: now, strategies: results, recommendation: recommendation(results),
  };
  return { comparison, credits: spent, conventionalStatus: a === 'error' ? 'error' : a ? 'ok' : 'empty' };
}
