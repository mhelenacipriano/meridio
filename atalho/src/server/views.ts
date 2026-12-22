// Read models for the API: feed, deal detail, recheck, health.

import type {
  DealCard, DealTag, FeedResponse, GapOut, HealthResponse, RegionId, StrategyResult, TripType, UserPrefs, WindowMonths,
} from '../shared/types';
import { countryName } from '../shared/countries';
import { dateRange } from '../shared/dates';
import { periodBounds } from './budget/allocator';
import { metrics } from './coverage/metrics';
import type { Discovery } from './discovery';
import { cheapEntries } from './funnel/gateways';
import type { CandidateRow, DealRow } from './store/db';

export interface FeedFilters {
  region: RegionId;
  airports: string[] | 'any';
  window: WindowMonths;
  trip: TripType;
  separateTickets: boolean;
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

/** Feed cards for a set of filters: one per destination, cheapest first-checked. */
function feedCards(d: Discovery, f: FeedFilters, notice: string | null): DealCard[] {
  const now = d.clock();
  const today = now.slice(0, 10);
  const prefs = d.prefs();
  const sel = f.airports === 'any' ? null : new Set(f.airports);
  const minChecked = new Date(Date.parse(now) - d.cfg.feed.maxAgeHours * 3600e3).toISOString();
  const byDest = new Map<string, DealCard>();
  for (const deal of d.store.deals('live')) {
    if (deal.checkedAt < minChecked) continue;
    const c = d.store.candidate(deal.candidateId);
    if (!c || c.region !== f.region || c.departDate < today || c.windowMonths > f.window) continue;
    if (!notice && c.tripType !== f.trip) continue;
    const s = pickStrategy(deal, f.separateTickets);
    if (!s) continue;
    const from = s.legs[0].from;
    if (sel && !sel.has(from)) continue;
    const card = toCard(d, deal, c, s, prefs);
    if (1 - card.price / card.typical < d.cfg.feed.minPctBelow) continue;
    // One card per destination: the cheapest, then the most recently checked.
    const cur = byDest.get(c.dest);
    if (!cur || card.price < cur.price || (card.price === cur.price && card.checkedAt > cur.checkedAt)) byDest.set(c.dest, card);
  }
  return [...byDest.values()];
}

export function feed(d: Discovery, f: FeedFilters): FeedResponse & { notice: string | null } {
  const now = d.clock();
  const sel = f.airports === 'any' ? null : new Set(f.airports);
  const discovered = new Set([d.cfg.discoveryTripType]);
  const notice = discovered.has(f.trip as 'round_trip') ? null
    : f.trip === 'one_way' || f.trip === 'round_trip'
      ? `${f.trip === 'one_way' ? 'One-way' : 'Round-trip'} discovery is off; showing ${d.cfg.discoveryTripType.replace('_', '-')} deals.`
      : `${f.trip === 'open_jaw' ? 'Open-jaw' : 'Multi-city'} trips are quoted per deal (open a deal to price one). Showing round-trip deals.`;

  const cards = feedCards(d, f, notice);
  cards.sort((a, b) => (b.typical - b.price) / b.typical - (a.typical - a.price) / a.typical);

  // Coverage of what the user is looking at: latest Stage 1 result for that scope.
  const since = new Date(Date.parse(now) - 7 * 864e5).toISOString();
  const scoped = d.store.searches(since).filter((s) => s.stage === 'stage1' && s.region === f.region && !s.cached &&
    (!sel || String(s.origins).split(',').some((o) => sel.has(o))));
  const last = scoped[scoped.length - 1];
  const providers = d.hub.providers('explore').map((p) => p.id);
  const updated = d.store.deals('live').map((x) => x.checkedAt).sort().pop() ?? null;
  return {
    region: f.region,
    deals: cards,
    gateways: f.region === 'europe'
      ? cheapEntries(d.cfg, d.store, now, { origins: sel ? [...sel] : undefined, window: f.window }).map((g) => {
        const deal = d.liveDealFor(g.code, f.window);
        return { ...g, dealId: deal?.id ?? null, dealPrice: deal?.bestTotal ?? null };
      })
      : [],
    // How many more destinations wider filters would show (for "show more" hints).
    more: {
      anyAirport: sel ? Math.max(0, feedCards(d, { ...f, airports: 'any' }, notice).length - cards.length) : 0,
      window12: f.window < 12 ? Math.max(0, feedCards(d, { ...f, window: 12 }, notice).length - cards.length) : 0,
    },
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
      airport: metrics(d.cfg, d.store, start, 'airport'),
      region: metrics(d.cfg, d.store, start, 'region'),
      provider: metrics(d.cfg, d.store, start, 'provider'),
      window: metrics(d.cfg, d.store, start, 'window'),
    },
    gaps,
    reallocations: d.store.reallocations(pb.period).slice(0, 20),
  };
}
