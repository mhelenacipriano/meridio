import { describe, expect, it } from 'vitest';
import { compareStrategies, evaluateStrategy, missProbability, recommendation, type CompareContext } from '../src/server/costing/compare';
import { seg, testConfig } from './helpers';

const cfg = testConfig();
const COUNTRY: Record<string, string> = { GRU: 'BR', FOR: 'BR', LIS: 'PT', FRA: 'DE', PRG: 'CZ', ORY: 'FR', CDG: 'FR', LHR: 'GB', MAD: 'ES' };
const ctx = (over: Partial<CompareContext> = {}): CompareContext => ({
  passengers: 1, checkedBags: 1, valueOfTimePerHour: 0, roundTrip: false,
  countryOf: (c) => COUNTRY[c] ?? null, cityOf: (c) => ({ LIS: 'Lisbon', FRA: 'Frankfurt', PRG: 'Prague', GRU: 'São Paulo', FOR: 'Fortaleza' }[c] ?? c),
  riskTolerance: 'medium', includeSeparateTickets: true, ...over,
});

// Mirrors the design's Prague example.
const A = { kind: 'conventional' as const, tickets: [{ price: 5140, provider: 'mock', source: 'google_flights', segments: [
  seg('GRU', 'FRA', '2027-04-10 18:05', '2027-04-11 05:40', 'LH', 'Lufthansa'),
  seg('FRA', 'PRG', '2027-04-11 07:50', '2027-04-11 08:55', 'LH', 'Lufthansa'),
] }] };
const B = { kind: 'gateway_onward' as const, tickets: [
  { price: 2310, provider: 'mock', source: 'google_flights', segments: [seg('GRU', 'LIS', '2027-04-10 16:20', '2027-04-11 03:10', 'TP', 'TAP')] },
  { price: 640, provider: 'mock', source: 'google_flights', segments: [seg('LIS', 'PRG', '2027-04-11 08:50', '2027-04-11 12:30', 'FR', 'Ryanair')] },
] };

describe('total-trip cost comparison', () => {
  it('sums fares, low-cost baggage, and labels the protected option', () => {
    const a = evaluateStrategy(cfg, ctx(), A);
    expect(a.total).toBe(5140);
    expect(a.separateTickets).toBe(false);
    expect(a.connections[0].protected).toBe(true);
    expect(a.risks).toEqual([]);
    expect(a.risk).toBe('Low');
    expect(a.path).toBe('GRU → FRA → PRG');
  });

  it('charges the low-cost carrier bag, flags self-transfer risks and Schengen entry', () => {
    const b = evaluateStrategy(cfg, ctx(), B);
    expect(b.costs.find((c) => c.kind === 'fare')!.amount).toBe(2950);
    expect(b.costs.find((c) => c.kind === 'baggage')!.amount).toBe(cfg.costing.baggage.FR.checkedFee);
    expect(b.total).toBe(2950 + 290);
    expect(b.separateTickets).toBe(true);
    expect(b.path).toBe('GRU → LIS  ·  LIS → PRG');
    const c = b.connections[0];
    expect(c.selfTransfer).toBe(true);
    expect(c.minutes).toBe(340);
    expect(c.minSafeMinutes).toBe(cfg.costing.minConnection.selfTransferWithBags);
    expect(c.schengenEntry).toBe(true);
    const keys = b.risks.map((r) => r.key);
    expect(keys).toEqual(expect.arrayContaining(['no_protection', 'recheck_bags', 'terminal_change', 'min_connection', 'schengen_entry']));
    // Risk allowance = P(miss) × max(floor, 1.8 × onward fare), and it is not cash.
    const p = missProbability(cfg, 340, 240);
    const risk = b.costs.find((x) => x.kind === 'risk')!;
    expect(risk.cash).toBe(false);
    expect(risk.amount).toBe(Math.round(p * Math.max(600, 640 * 1.8)));
    expect(b.effectiveTotal).toBe(b.total + risk.amount);
  });

  it('adds airport transfer cost and time when the connection changes airports', () => {
    const s = evaluateStrategy(cfg, ctx({ checkedBags: 0 }), { kind: 'gateway_onward', tickets: [
      { price: 2000, provider: 'm', source: 's', segments: [seg('GRU', 'ORY', '2027-04-10 16:00', '2027-04-11 03:00')] },
      { price: 500, provider: 'm', source: 's', segments: [seg('CDG', 'PRG', '2027-04-11 09:00', '2027-04-11 10:40', 'AF', 'Air France')] },
    ] });
    const [cost] = cfg.costing.airportTransfers['CDG-ORY'];
    expect(s.costs.find((c) => c.kind === 'transfer')!.amount).toBe(cost);
    expect(s.connections[0].airportChange).toBe('ORY → CDG');
    expect(s.connections[0].minSafeMinutes).toBe(cfg.costing.minConnection.selfTransferNoBags + cfg.costing.minConnection.airportChangeExtra);
    expect(s.risks.some((r) => r.key === 'airport_change')).toBe(true);
  });

  it('adds an overnight hotel for long or overnight self-transfers (strategy C)', () => {
    const s = evaluateStrategy(cfg, ctx(), { kind: 'positioning', tickets: [
      { price: 420, provider: 'm', source: 's', segments: [seg('FOR', 'GRU', '2027-04-09 18:20', '2027-04-09 21:45', 'G3', 'GOL')] },
      { price: 3380, provider: 'm', source: 's', segments: [seg('GRU', 'MAD', '2027-04-10 17:40', '2027-04-11 04:50', 'IB', 'Iberia')] },
    ] });
    expect(s.connections[0].overnight).toBe(true);
    expect(s.costs.find((c) => c.kind === 'overnight')!.amount).toBe(cfg.costing.overnight.hotel.GRU);
    // GOL charges a bag on a domestic-only ticket.
    expect(s.costs.find((c) => c.kind === 'baggage')!.amount).toBe(cfg.costing.baggage.G3.checkedFee);
    expect(s.connections[0].minSafeMinutes).toBe(cfg.costing.minConnection.domesticToInternational);
  });

  it('doubles per-direction costs for round trips and multiplies by passengers', () => {
    const one = evaluateStrategy(cfg, ctx(), B);
    const rt = evaluateStrategy(cfg, ctx({ roundTrip: true, passengers: 2 }), B);
    const bag = (x: typeof one) => x.costs.find((c) => c.kind === 'baggage')!.amount;
    expect(bag(rt)).toBe(bag(one) * 2 * 2);
  });

  it('marks a too-short self-transfer as High risk', () => {
    const s = evaluateStrategy(cfg, ctx(), { kind: 'gateway_onward', tickets: [
      B.tickets[0], { ...B.tickets[1], segments: [seg('LIS', 'PRG', '2027-04-11 04:30', '2027-04-11 08:10', 'FR', 'Ryanair')] },
    ] });
    expect(s.risk).toBe('High');
  });

  it('computes savings vs conventional, door-to-door time, and picks best by effective cost', () => {
    const res = compareStrategies(cfg, ctx({ valueOfTimePerHour: 25 }), [A, B]);
    const [a, b] = res;
    expect(b.savingsVsConventional).toBe(a.total - b.total);
    expect(b.savingsPct).toBeCloseTo((a.total - b.total) / a.total);
    expect(a.doorToDoorMin).toBe(A.tickets[0].segments.reduce((s, x) => s + x.durationMin, 0) + 130 + cfg.costing.doorBufferMinutes);
    expect(b.best).toBe(true);
    expect(recommendation(res)).toMatch(/^Lisbon, then a separate ticket\. Save R\$/);
  });

  it('never picks a separate-ticket option when the user excludes them', () => {
    const res = compareStrategies(cfg, ctx({ includeSeparateTickets: false }), [A, B]);
    expect(res.find((r) => r.best)!.kind).toBe('conventional');
    // Still returned, still labeled.
    expect(res.find((r) => r.kind === 'gateway_onward')!.separateTickets).toBe(true);
  });
});
