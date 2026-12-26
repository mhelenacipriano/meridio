// Read models for the API: feed, deal detail, recheck, health.

import type {
  DealCard, DealTag, FareRow, FeedResponse, GapOut, HealthResponse, RegionId, StrategyResult, TripType, UserPrefs, WindowMonths,
} from '../shared/types';
import { countryName } from '../shared/countries';
import { dateRange, lasts, type TripLength } from '../shared/dates';
import { periodBounds } from './budget/allocator';
import { metrics } from './coverage/metrics';
import { answers, type Discovery } from './discovery';
import { cheapEntries, listFares } from './funnel/gateways';
import type { CandidateRow, DealRow } from './store/db';

export interface FeedFilters {
  region: RegionId;
  airports: string[] | 'any';
  window: WindowMonths;
  trip: TripType;
  separateTickets: boolean;
  length?: TripLength;
}

/** Strategy the card shows: best overall, or the best protected one when separate tickets are off. */
export function pickStrategy(deal: DealRow, separateTickets: boolean): StrategyResult | null {
  const s = deal.comparison.strategies;
  const pool = separateTickets ? s : s.filter((x) => !x.separateTickets);
  if (!pool.length) return null;
  return (separateTickets && s.find((x) => x.best)) || pool.reduce((a, b) => (b.effectiveTotal < a.effectiveTotal ? b : a));
}

/** Typical price on the same terms as the deal total (fare baseline + non-fare costs of A). */
export function typicalFor(deal: DealRow): number {
  const conv = deal.comparison.strategies.find((x) => x.kind === 'conventional');
  const extras = conv ? conv.total - conv.costs.filter((c) => c.kind === 'fare').reduce((s, c) => s + c.amount, 0) : 0;
  return Math.round(deal.baseline + extras);
}

export function toCard(d: Discovery, deal: DealRow, c: CandidateRow, s: StrategyResult, prefs: UserPrefs): DealCard {
  const gateways = new Map(d.store.gateways().map((g) => [g.code, g.source]));
  const tags: DealTag[] = [];
  if (s.legs.length === 1) tags.push('Direct');
  if (s.separateTickets) tags.push('Self-transfer');
  if (c.unsolicited) tags.push("You didn't search this");
  if (c.unlistedGateway || gateways.get(c.dest) === 'promoted') tags.push('Unexpected gateway');
  void prefs;
  const route = s.separateTickets ? [s.legs[0].from, ...s.legs.map((l) => l.to)].filter((x, i, a) => a[i - 1] !== x).join(' → ') : [s.legs[0].from, ...s.legs.map((l) => l.to)].join(' → ');
  return {
    id: deal.id, city: c.destName, country: countryName(c.country) || deal.comparison.destination.country, code: c.dest, region: c.region,
    from: s.legs[0].from, route, stops: s.separateTickets ? `${s.tickets} tickets` : s.legs.length === 1 ? 'Direct' : `${s.legs.length - 1} stop${s.legs.length > 2 ? 's' : ''}`,
    price: s.total, typical: typicalFor(deal), baselineSource: c.baselineSource as DealCard['baselineSource'], dates: dateRange(c.departDate, c.returnDate),
    departDate: c.departDate, returnDate: c.returnDate ?? undefined, windowMonths: c.windowMonths, tripType: c.tripType,
    durationMin: s.doorToDoorMin, tags, selfTransfer: s.separateTickets, exceptional: deal.exceptional,
    hasComparison: deal.comparison.strategies.length > 1, provider: s.legs[0].provider, checkedAt: deal.checkedAt,
  };
}

/** Trips already fully checked that are still live and match the filters. */
function checkedTrips(d: Discovery, f: FeedFilters, notice: string | null): FareRow[] {
  const now = d.clock();
  const today = now.slice(0, 10);
  const prefs = d.prefs();
  const sel = f.airports === 'any' ? null : new Set(f.airports);
  const minChecked = new Date(Date.parse(now) - d.cfg.feed.maxAgeHours * 3600e3).toISOString();
  const byTrip = new Map<string, { row: FareRow; checkedAt: string }>();
  for (const deal of d.store.deals('live')) {
    if (deal.checkedAt < minChecked) continue;
    const c = d.store.candidate(deal.candidateId);
    if (!c || c.region !== f.region || c.departDate < today || c.windowMonths > f.window || !lasts(c, f.length)) continue;
    if (!notice && c.tripType !== f.trip) continue;
    if (notice && c.tripType !== d.cfg.discoveryTripType) continue;
    const s = pickStrategy(deal, f.separateTickets);
    if (!s) continue;
    const from = s.legs[0].from;
    if (sel && !sel.has(from)) continue;
    const card = toCard(d, deal, c, s, prefs);
    const key = `${c.dest}|${c.departDate}|${c.returnDate}|${from}`;
    const row: FareRow = {
      key: `checked|${key}`, code: c.dest, city: c.destName, country: card.country, from, origins: [from],
      departDate: c.departDate, returnDate: c.returnDate, tripType: c.tripType, price: card.price, baseline: card.typical,
      usualSource: card.baselineSource === 'route_history' ? 'history' : card.baselineSource === 'provider_typical' ? 'provider' : 'region',
      pctBelow: 1 - card.price / card.typical, stops: s.separateTickets ? null : s.legs.length - 1, durationMin: s.doorToDoorMin,
      dealId: deal.id, separateTickets: s.separateTickets, seenAt: deal.checkedAt, cached: false, link: null,
    };
    // One line per trip: the cheapest, then the most recently checked.
    const cur = byTrip.get(key);
    if (!cur || row.price < cur.row.price || (row.price === cur.row.price && deal.checkedAt > cur.checkedAt)) byTrip.set(key, { row, checkedAt: deal.checkedAt });
  }
  return [...byTrip.values()].map((x) => x.row);
}

/** The trip type to list: the one asked for when there are fares of that kind. */
const shownTrip = (d: Discovery, f: FeedFilters): TripType => ((d.tripTypes() as TripType[]).includes(f.trip) ? f.trip : d.cfg.discoveryTripType);

/** Checked trips, plus every scanned fare that hasn't been checked, cheapest first. */
function fareList(d: Discovery, f: FeedFilters, notice: string | null): FareRow[] {
  const checked = checkedTrips(d, f, notice);
  const done = (x: { code: string; departDate: string; returnDate: string | null; from: string | null; origins: string[] }) => checked.some((c) =>
    c.code === x.code && c.departDate === x.departDate && c.returnDate === x.returnDate && (x.from ? c.from === x.from : x.origins.includes(c.from!)));
  const seen = listFares(d.cfg, d.store, d.clock(), f.region, { origins: f.airports === 'any' ? undefined : f.airports, window: f.window, length: f.length, trip: shownTrip(d, f) })
    .filter((x) => !done(x));
  const countries = new Map(d.store.observationsSince(new Date(Date.parse(d.clock()) - 7 * 864e5).toISOString(), f.region).map((o) => [o.dest, o.country]));
  return [...checked, ...seen.map((x) => ({ ...x, country: countryName(countries.get(x.code) ?? null) || '', dealId: null, separateTickets: false }))]
    .sort((a, b) => a.price - b.price);
}

export function feed(d: Discovery, f: FeedFilters): FeedResponse & { notice: string | null } {
  const now = d.clock();
  const sel = f.airports === 'any' ? null : new Set(f.airports);
  const trip = shownTrip(d, f);
  const notice = trip === f.trip ? null
    : f.trip === 'one_way' || f.trip === 'round_trip'
      ? `${f.trip === 'one_way' ? 'One-way' : 'Round-trip'} discovery is off; showing ${d.cfg.discoveryTripType.replace('_', '-')} deals.`
      : `${f.trip === 'open_jaw' ? 'Open-jaw' : 'Multi-city'} trips are quoted per deal (open a deal to price one). Showing round-trip deals.`;

  // Coverage of what the user is looking at: latest Stage 1 result for that scope.
  const since = new Date(Date.parse(now) - 7 * 864e5).toISOString();
  const scoped = d.store.searches(since).filter((s) => s.stage === 'stage1' && s.region === f.region && !s.cached &&
    (!sel || String(s.origins).split(',').some((o) => sel.has(o))));
  const last = scoped[scoped.length - 1];
  const providers = d.hub.providers('explore').map((p) => p.id);
  const seenAt = d.store.observationsSince(since, f.region).map((o) => o.observedAt);
  const updated = [...seenAt, ...d.store.deals('live').map((x) => x.checkedAt)].reduce<string | null>((a, b) => (!a || b > a ? b : a), null);
  return {
    region: f.region,
    fares: fareList(d, f, notice),
    gateways: cheapEntries(d.cfg, d.store, now, { region: f.region, origins: sel ? [...sel] : undefined, window: f.window, length: f.length, trip }).map((g) => {
      const accept = answers(d, f.airports, f.length, trip);
      const tripOf = (deal: DealRow) => {
        const c = d.store.candidate(deal.candidateId)!;
        return { from: pickStrategy(deal, true)?.legs[0]?.from ?? null, departDate: c.departDate, returnDate: c.returnDate };
      };
      // A check of the very trip shown comes before a cheaper check of another one.
      const same = (deal: DealRow) => {
        const t = tripOf(deal);
        return accept(deal) && t.departDate === g.departDate && t.returnDate === g.returnDate && (g.from ? t.from === g.from : g.origins.includes(t.from!));
      };
      const deal = d.liveDealFor(g.code, f.window, same) ?? d.liveDealFor(g.code, f.window, accept);
      return { ...g, dealId: deal?.id ?? null, dealPrice: deal?.bestTotal ?? null, ...(deal && { dealTrip: tripOf(deal) }) };
    }),
    updatedAt: updated,
    coverage: {
      status: last ? (last.status as FeedResponse['coverage']['status']) : 'unknown',
      lastChecked: last?.at ?? null,
      provider: last?.provider ?? null,
      alternativeProviders: providers.filter((p) => p !== last?.provider).length,
    },
    notice,
  };
}

export function dealDetail(d: Discovery, id: string) {
  const deal = d.store.deal(id);
  if (!deal) return null;
  const c = d.store.candidate(deal.candidateId)!;
  const s = pickStrategy(deal, true)!;
  return { card: toCard(d, deal, c, s, d.prefs()), comparison: deal.comparison, status: deal.status };
}

/**
 * Re-price a deal before booking. Returns unchanged / price_changed / expired.
 * "Expired" requires the provider to answer with no fares for the itinerary;
 * an error is reported as unavailable, not expired.
 */
export async function recheck(d: Discovery, id: string) {
  const deal = d.store.deal(id);
  if (!deal) return null;
  const c = d.store.candidate(deal.candidateId)!;
  const before = pickStrategy(deal, true)!;
  const r = await d.detail(c, d.prefs(), true);
  if (!r.ok) {
    if (r.status === 'error') return { state: 'unavailable' as const, message: 'Our source is not answering right now. Try again shortly.' };
    d.store.putDeal({ ...deal, status: 'expired', checkedAt: d.clock() });
    const alternatives = d.store.deals('live')
      .map((x) => ({ x, c: d.store.candidate(x.candidateId)! }))
      .filter(({ x, c: cc }) => x.id !== id && (cc.dest === c.dest || cc.region === c.region))
      .slice(0, 3)
      .map(({ x, c: cc }) => { const s = pickStrategy(x, true)!; return { id: x.id, name: cc.destName, route: s.path, price: s.total, tag: s.separateTickets ? 'Self-transfer' : cc.unsolicited ? "You didn't search this" : 'Protected' }; });
    return { state: 'expired' as const, before: before.total, alternatives };
  }
  const after = pickStrategy(d.store.deal(id)!, true)!;
  if (after.total === before.total) return { state: 'unchanged' as const, price: after.total };
  return { state: 'price_changed' as const, before: before.total, after: after.total, typical: typicalFor(deal), route: after.path };
}

export function health(d: Discovery): HealthResponse {
  const now = d.clock();
  const pb = periodBounds(now);
  const start = `${pb.period}-01T00:00:00.000Z`;
  const spent = d.budget.spent(now);
  const total = d.cfg.budget.monthlyCredits;
  const spentAll = Object.values(spent).reduce((s, x) => s + x, 0);
  const rate = pb.elapsed > 0 ? spentAll / pb.elapsed : 0; // credits per period at current pace
  const runOut = rate > total ? new Date(Date.parse(start) + (total / rate) * (Date.parse(pb.endIso) - Date.parse(start))).toISOString() : null;
  const shares = d.budget.shares(now);
  const buckets = [
    ...d.cfg.budget.buckets.map((b) => ({ bucket: b.id, name: b.name, share: shares[b.id], allocated: Math.round(d.budget.allocated(b.id, now)), spent: Math.round(spent[b.id]) })),
    { bucket: 'recovery' as const, name: 'Gap recovery (capped)', share: d.cfg.budget.recoveryShare, allocated: Math.round(d.budget.recoveryCredits()), spent: Math.round(spent.recovery) },
  ];
  // One entry per airport/region/provider; the affected windows are listed together.
  const grouped = new Map<string, GapOut>();
  for (const g of d.store.gaps()) {
    const k = `${g.airport}|${g.region}|${g.provider}`;
    const cur = grouped.get(k);
    if (cur) {
      cur.windows.push(g.windowMonths);
      if (g.streak > cur.streak) Object.assign(cur, { streak: g.streak, runs: g.runs, evidence: g.evidence, action: g.action, status: g.status });
      if (g.lastOkAt && (!cur.lastOk || g.lastOkAt > cur.lastOk)) cur.lastOk = g.lastOkAt;
      continue;
    }
    grouped.set(k, { key: k, airport: g.airport, region: g.region, provider: g.provider, windows: [g.windowMonths], streak: g.streak, runs: g.runs, lastOk: g.lastOkAt, status: g.status, evidence: g.evidence, action: g.action });
  }
  const gaps = [...grouped.values()].map((g) => ({ ...g, windows: [...g.windows].sort((a, b) => a - b) })).sort((a, b) => b.streak - a.streak);
  return {
    period: pb.period, dayOfPeriod: pb.dayOfPeriod, daysInPeriod: pb.days, totalCredits: total, spent: Math.round(spentAll), projectedRunOut: runOut,
    buckets,
    perf: {
      // Airports only the free sources looked at would bury the ones searches are spent on.
      airport: metrics(d.cfg, d.store, start, 'airport').filter((r) => r.credits > 0 || d.cfg.brAirports.some((a) => a.code === r.name && a.tier !== 'other')),
      region: metrics(d.cfg, d.store, start, 'region'),
      provider: metrics(d.cfg, d.store, start, 'provider'),
      window: metrics(d.cfg, d.store, start, 'window'),
    },
    gaps,
    reallocations: d.store.reallocations(pb.period).slice(0, 20),
    history: d.store.historySummary(),
    routeHistory: d.store.routeHistorySummary(),
  };
}
