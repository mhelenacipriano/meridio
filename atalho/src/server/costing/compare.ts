// Total-trip cost comparison: A conventional, B cheap gateway + onward,
// C domestic positioning (and B+C). Pure functions; unit-tested.
//
// Money: total = fares + baggage + airport transfers + overnight hotels (cash).
// Ranking: effectiveTotal = total + connection-risk allowance + value of time.
// Separate-ticket connections are always labeled and carry their risks.

import type { ConnectionOut, CostLine, LegOut, RiskLevel, SelfTransferRisk, StrategyKind, StrategyResult } from '../../shared/types';
import type { Config } from '../config/load';
import type { Segment } from '../providers/types';

export interface TicketIn {
  segments: Segment[];
  /** Fare for all passengers, in BRL. Round-trip price when roundTrip. */
  price: number;
  /** Set on a round-trip ticket: the day its return flight leaves. */
  returnDate?: string;
  provider: string;
  source: string;
}

export interface StrategyIn {
  kind: StrategyKind;
  tickets: TicketIn[];
}

export interface CompareContext {
  passengers: number;
  checkedBags: number;
  valueOfTimePerHour: number;
  /** Prices are round-trip; the return mirrors the outbound legs. */
  roundTrip: boolean;
  countryOf: (airport: string) => string | null;
  cityOf: (airport: string) => string;
  riskTolerance: 'low' | 'medium' | 'high';
  includeSeparateTickets: boolean;
}

const LETTER: Record<StrategyKind, StrategyResult['letter']> = { conventional: 'A', gateway_onward: 'B', positioning: 'C', positioning_gateway: 'B+C' };
const minutes = (t: string) => Date.parse(t.replace(' ', 'T') + ':00Z') / 6e4;
const fmtDur = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;

export function transferBetween(cfg: Config, a: string, b: string): { cost: number; minutes: number } | null {
  if (a === b) return null;
  const k = [a, b].sort().join('-');
  const t = cfg.costing.airportTransfers[k];
  return t ? { cost: t[0], minutes: t[1] } : { cost: 450, minutes: 120 }; // unknown pair: conservative default
}

export function bagPolicy(cfg: Config, carrier: string) {
  return cfg.costing.baggage[carrier] ?? cfg.costing.baggage.default;
}

export function missProbability(cfg: Config, bufferMin: number, minSafe: number): number {
  const r = cfg.costing.risk;
  const extra = bufferMin - minSafe;
  return Math.min(0.9, r.missProbAtMin * Math.pow(0.5, extra / r.halvingMinutes));
}

function connectionsOf(cfg: Config, ctx: CompareContext, tickets: TicketIn[]) {
  const flat: { seg: Segment; ticket: number }[] = [];
  tickets.forEach((t, i) => t.segments.forEach((seg) => flat.push({ seg, ticket: i + 1 })));
  const conns: (ConnectionOut & { afterIndex: number; nextTicket: number })[] = [];
  for (let i = 0; i < flat.length - 1; i++) {
    const a = flat[i].seg;
    const b = flat[i + 1].seg;
    const self = flat[i].ticket !== flat[i + 1].ticket;
    const gap = minutes(b.depart) - minutes(a.arrive);
    const xfer = transferBetween(cfg, a.to, b.from);
    const domToIntl = self && ctx.countryOf(a.from) === 'BR' && ctx.countryOf(a.to) === 'BR' && ctx.countryOf(b.to) !== 'BR';
    const mc = cfg.costing.minConnection;
    let minSafe = self ? (ctx.checkedBags > 0 ? mc.selfTransferWithBags : mc.selfTransferNoBags) : 60;
    if (xfer) minSafe += mc.airportChangeExtra;
    if (domToIntl) minSafe = Math.max(minSafe, mc.domesticToInternational);
    const night = crossesNight(cfg, a.arrive, b.depart);
    const overnight = gap >= cfg.costing.overnight.thresholdHours * 60 || night;
    const arrCountry = ctx.countryOf(a.to);
    const fromCountry = ctx.countryOf(a.from);
    const schengenEntry = !!arrCountry && !cfg.nonSchengenCountries.includes(arrCountry) && arrCountry !== 'BR' && isEurope(cfg, arrCountry) &&
      (!fromCountry || !isEurope(cfg, fromCountry) || cfg.nonSchengenCountries.includes(fromCountry));
    const termMin = !xfer && self ? cfg.costing.terminalChangeMinutes[a.to] ?? null : null;
    const where = xfer ? `${ctx.cityOf(a.to)} ${a.to} → ${b.from}` : `${ctx.cityOf(a.to)} ${a.to}`;
    conns.push({
      afterIndex: i,
      nextTicket: flat[i + 1].ticket,
      at: a.to,
      minutes: gap,
      protected: !self,
      selfTransfer: self,
      overnight,
      airportChange: xfer ? `${a.to} → ${b.from}` : null,
      terminalChange: termMin != null ? `check terminals at ${a.to} (allow about ${termMin} min if they differ)` : null,
      schengenEntry: self && schengenEntry,
      minSafeMinutes: minSafe,
      note: self
        ? `${xfer ? `Change airports (${where}). ` : ''}Collect bags, exit, re-check for ticket ${flat[i + 1].ticket}.${overnight ? ` ${fmtDur(gap)} wait.` : ''}`
        : `${xfer ? `Change airports (${where}). ` : ''}Protected. Bags checked through.`,
    });
  }
  return { flat, conns };
}

function isEurope(cfg: Config, iso: string) {
  return cfg.regions.find((r) => r.id === 'europe')!.countries.includes(iso);
}

/** True when the layover covers enough of the local night that the traveller needs a bed. */
function crossesNight(cfg: Config, arrive: string, depart: string): boolean {
  const { nightStartHour, nightEndHour, minNightMinutes } = cfg.costing.overnight;
  const a = minutes(arrive);
  const d = minutes(depart);
  let night = 0;
  for (let t = a; t < d; t += 15) {
    const h = ((t / 60) % 24 + 24) % 24;
    if (h >= nightStartHour && h < nightEndHour) night += 15;
  }
  return night >= minNightMinutes;
}

export function evaluateStrategy(cfg: Config, ctx: CompareContext, s: StrategyIn): Omit<StrategyResult, 'savingsVsConventional' | 'savingsPct' | 'best'> {
  const dirs = ctx.roundTrip ? 2 : 1;
  const pax = ctx.passengers;
  const { flat, conns } = connectionsOf(cfg, ctx, s.tickets);
  const costs: CostLine[] = [];

  // Fares.
  const fares = s.tickets.reduce((x, t) => x + t.price, 0);
  costs.push({
    kind: 'fare', label: 'Fares', cash: true, amount: fares,
    note: s.tickets.length === 1 ? '1 ticket' : s.tickets.map((t) => `${t.segments[0].carrierName || t.segments[0].carrier} ${brl(t.price)}`).join(' + '),
  });

  // Baggage, per ticket (per direction for round trips).
  let bags = 0;
  const bagNotes: string[] = [];
  for (const t of s.tickets) {
    const carrier = t.segments[0].carrier;
    const pol = bagPolicy(cfg, carrier);
    const domestic = t.segments.every((g) => ctx.countryOf(g.from) === 'BR' && ctx.countryOf(g.to) === 'BR');
    const applies = pol.lowCost || (cfg.costing.domesticOnlyBagCarriers.includes(carrier) ? domestic : true);
    if (!applies) continue;
    const perDir = ctx.checkedBags > 0 ? pol.checkedFee * ctx.checkedBags : pol.cabinFee;
    const fee = perDir * pax * dirs;
    if (fee > 0) { bags += fee; bagNotes.push(`${t.segments[0].carrierName || carrier} ${ctx.checkedBags > 0 ? `${ctx.checkedBags}×checked` : 'cabin'}`); }
  }
  costs.push({ kind: 'baggage', label: 'Baggage', cash: true, amount: bags, note: bags ? bagNotes.join(', ') : ctx.checkedBags ? 'included' : 'cabin only' });

  // Airport transfers.
  let transfers = 0;
  let transferMin = 0;
  const tNotes: string[] = [];
  for (const c of conns) {
    if (!c.airportChange) continue;
    const [a, b] = c.airportChange.split(' → ');
    const x = transferBetween(cfg, a, b)!;
    transfers += x.cost * pax * dirs;
    transferMin += x.minutes;
    tNotes.push(c.airportChange);
  }
  costs.push({ kind: 'transfer', label: 'Airport transfers', cash: true, amount: transfers, note: transfers ? tNotes.join(', ') : 'same airport' });

  // Overnight hotels (a room per two travellers).
  let hotel = 0;
  const hNotes: string[] = [];
  for (const c of conns) {
    if (!c.overnight) continue;
    const per = cfg.costing.overnight.hotel[c.at] ?? cfg.costing.overnight.defaultHotel;
    hotel += per * Math.ceil(pax / 2) * dirs;
    hNotes.push(`1 night, ${c.at}`);
  }
  costs.push({ kind: 'overnight', label: 'Overnight hotel', cash: true, amount: hotel, note: hotel ? hNotes.join(', ') : 'not needed' });

  // Connection-risk allowance for separate tickets: P(miss) × cost of a new onward fare.
  let riskCost = 0;
  let underMin = false;
  for (const c of conns) {
    if (!c.selfTransfer) continue;
    const next = s.tickets[c.nextTicket - 1];
    const legFare = next.price / dirs;
    const replace = Math.max(cfg.costing.risk.replacementFloor * pax, legFare * cfg.costing.risk.replacementMultiplier);
    const p = c.overnight ? missProbability(cfg, 24 * 60, c.minSafeMinutes) : missProbability(cfg, c.minutes, c.minSafeMinutes);
    if (c.minutes < c.minSafeMinutes && !c.overnight) underMin = true;
    riskCost += p * replace * dirs;
  }
  riskCost = Math.round(riskCost);
  if (riskCost > 0) costs.push({ kind: 'risk', label: 'Missed-connection allowance', cash: false, amount: riskCost, note: 'expected cost, not charged' });

  const total = Math.round(fares + bags + transfers + hotel);
  const flying = flat.reduce((x, f) => x + f.seg.durationMin, 0);
  const ground = conns.reduce((x, c) => x + Math.max(0, c.minutes), 0);
  const doorToDoorMin = flying + ground + cfg.costing.doorBufferMinutes;
  const effectiveTotal = Math.round(total + riskCost + (doorToDoorMin / 60) * ctx.valueOfTimePerHour * pax * dirs);

  const ratio = total > 0 ? riskCost / total : 0;
  const risk: RiskLevel = underMin || ratio >= cfg.costing.risk.highAt ? 'High' : ratio >= cfg.costing.risk.mediumAt ? 'Medium' : 'Low';

  const legs: LegOut[] = flat.map(({ seg, ticket }) => ({
    from: seg.from, to: seg.to, departTime: seg.depart.slice(11, 16), arriveTime: seg.arrive.slice(11, 16) + dayShift(seg.depart, seg.arrive),
    carrier: seg.carrierName || seg.carrier, flightNumber: seg.flightNumber, durationMin: seg.durationMin, ticket,
    provider: s.tickets[ticket - 1].provider, source: s.tickets[ticket - 1].source,
  }));

  const separate = s.tickets.length > 1;
  const risks = separate ? selfTransferRisks(conns, ctx, s.tickets) : [];
  const stops = flat.map((f) => f.seg.from).concat(flat[flat.length - 1].seg.to);
  const path = separate
    ? s.tickets.map((t) => [t.segments[0].from, ...t.segments.map((g) => g.to)].join(' → ')).join('  ·  ')
    : stops.join(' → ');
  return {
    kind: s.kind, letter: LETTER[s.kind], title: titleFor(s, ctx), path, tickets: s.tickets.length, separateTickets: separate,
    legs, connections: conns.map(({ afterIndex: _a, nextTicket: _n, ...c }) => c),
    bookings: s.tickets.map((t, i) => ({
      ticket: i + 1, from: t.segments[0].from, to: t.segments[t.segments.length - 1].to,
      departDate: t.segments[0].depart.slice(0, 10), returnDate: ctx.roundTrip ? t.returnDate ?? null : null,
    })),
    costs, total, effectiveTotal, doorToDoorMin, risk, risks,
  };
}

function selfTransferRisks(conns: ConnectionOut[], ctx: CompareContext, tickets: TicketIn[]): SelfTransferRisk[] {
  const out: SelfTransferRisk[] = [];
  const st = conns.filter((c) => c.selfTransfer);
  if (!st.length) return out;
  const last = tickets[tickets.length - 1];
  out.push({ key: 'no_protection', title: 'No protection if a leg is delayed.', detail: `Miss ticket ${tickets.length}${last.segments[0].carrierName ? ` (${last.segments[0].carrierName})` : ''} and you buy a new fare. The airlines on separate tickets won't rebook you.` });
  if (ctx.checkedBags > 0) out.push({ key: 'recheck_bags', title: 'Re-check your bag.', detail: `Collect it at ${st.map((c) => c.at).join(', ')} and check in again for the next ticket.` });
  const ac = st.filter((c) => c.airportChange);
  out.push(ac.length
    ? { key: 'airport_change', title: 'Airport change:', detail: ac.map((c) => c.airportChange).join(', ') + '. Transfer time and cost are included above.' }
    : { key: 'terminal_change', title: 'Airport or terminal change:', detail: `same airport. ${st.map((c) => c.terminalChange).filter(Boolean).map((t) => t![0].toUpperCase() + t!.slice(1)).join('; ') || 'Check terminals before booking'}.` });
  out.push({ key: 'min_connection', title: 'Minimum safe connection:', detail: st.map((c) => `${fmtDur(c.minSafeMinutes)} at ${c.at}; this itinerary has ${c.overnight ? `an overnight (${fmtDur(c.minutes)})` : fmtDur(c.minutes)}`).join('. ') + '.' });
  const sch = st.filter((c) => c.schengenEntry);
  if (sch.length) out.push({ key: 'schengen_entry', title: 'Schengen entry at the gateway.', detail: `Passport control happens at ${sch.map((c) => c.at).join(', ')}, before you can re-check. Queues count against your connection.` });
  if (ctx.roundTrip) out.push({ key: 'no_protection', title: 'Same risks on the way back.', detail: 'The return mirrors these tickets.' });
  return out;
}

function titleFor(s: StrategyIn, ctx: CompareContext): string {
  const t0 = s.tickets[0];
  if (s.kind === 'conventional') {
    const segs = t0.segments;
    return segs.length === 1 ? 'One ticket, direct' : `One ticket via ${segs.slice(0, -1).map((g) => ctx.cityOf(g.to)).join(', ')}`;
  }
  if (s.kind === 'gateway_onward') return `${ctx.cityOf(t0.segments[t0.segments.length - 1].to)}, then a separate ticket`;
  if (s.kind === 'positioning') return `${ctx.cityOf(t0.segments[0].from)} to ${ctx.cityOf(t0.segments[t0.segments.length - 1].to)} first`;
  return `Position, then via ${ctx.cityOf(s.tickets[1].segments[s.tickets[1].segments.length - 1].to)}`;
}

export function dayShift(depart: string, arrive: string): string {
  const d = Math.round((Date.parse(arrive.slice(0, 10)) - Date.parse(depart.slice(0, 10))) / 864e5);
  return d > 0 ? ` +${d}` : '';
}

const brl = (n: number) => 'R$ ' + Math.round(n).toLocaleString('pt-BR');

/**
 * Compare strategies. The first `conventional` entry is the baseline for savings.
 * Best value = lowest effectiveTotal among strategies the user accepts
 * (separate tickets only when allowed; High risk excluded for low tolerance).
 */
export function compareStrategies(cfg: Config, ctx: CompareContext, inputs: StrategyIn[]): StrategyResult[] {
  const evaluated = inputs.map((s) => evaluateStrategy(cfg, ctx, s));
  const conv = evaluated.find((e) => e.kind === 'conventional');
  const base = conv?.total ?? null;
  const results: StrategyResult[] = evaluated.map((e) => ({
    ...e,
    savingsVsConventional: base != null ? base - e.total : 0,
    savingsPct: base ? (base - e.total) / base : 0,
    best: false,
  }));
  const eligible = results.filter((r) =>
    (ctx.includeSeparateTickets || !r.separateTickets) && !(ctx.riskTolerance === 'low' && r.risk === 'High') && !(ctx.riskTolerance === 'low' && r.separateTickets && r.risk !== 'Low'));
  const pool = eligible.length ? eligible : results.filter((r) => !r.separateTickets);
  if (pool.length) pool.reduce((a, b) => (b.effectiveTotal < a.effectiveTotal ? b : a)).best = true;
  return results;
}

export function recommendation(results: StrategyResult[]): string | null {
  const best = results.find((r) => r.best);
  const conv = results.find((r) => r.kind === 'conventional');
  if (!best) return null;
  if (!conv || best === conv) return `${best.title}. Cheapest overall once time and risk are counted.`;
  const extra = best.doorToDoorMin - conv.doorToDoorMin;
  const time = extra > 0 ? ` for ${fmtDur(extra)} more travel` : extra < 0 ? ` and ${fmtDur(-extra)} less travel` : '';
  return `${best.title}. Save ${brl(best.savingsVsConventional)}${time}.`;
}
