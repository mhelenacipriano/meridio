// Deterministic offline provider for development, demos and tests.
// Same query → same answer. Enable with ATALHO_PROVIDER=mock (the default
// when no API key is configured). Never used when a real key is present
// unless explicitly asked for.

import type { BookingOffer, Engine, RegionId } from '../../shared/types';
import {
  classify,
  type DealsQuery,
  type ExploreQuery,
  type FareObservation,
  type FlightOption,
  type FlightProvider,
  type FlightsQuery,
  type FlightsResult,
  type ProviderResponse,
  type Segment,
} from './types';

interface Place { code: string; city: string; country: string; region: RegionId | 'br'; factor: number; hub?: string }

export const MOCK_PLACES: Place[] = [
  { code: 'LIS', city: 'Lisbon', country: 'Portugal', region: 'europe', factor: 0.82 },
  { code: 'OPO', city: 'Porto', country: 'Portugal', region: 'europe', factor: 0.86, hub: 'LIS' },
  { code: 'MAD', city: 'Madrid', country: 'Spain', region: 'europe', factor: 0.88 },
  { code: 'BCN', city: 'Barcelona', country: 'Spain', region: 'europe', factor: 0.95, hub: 'MAD' },
  { code: 'CDG', city: 'Paris', country: 'France', region: 'europe', factor: 1.0 },
  { code: 'FCO', city: 'Rome', country: 'Italy', region: 'europe', factor: 0.97 },
  { code: 'MXP', city: 'Milan', country: 'Italy', region: 'europe', factor: 1.02 },
  { code: 'LHR', city: 'London', country: 'United Kingdom', region: 'europe', factor: 1.1 },
  { code: 'AMS', city: 'Amsterdam', country: 'Netherlands', region: 'europe', factor: 1.05 },
  { code: 'FRA', city: 'Frankfurt', country: 'Germany', region: 'europe', factor: 1.0 },
  { code: 'PRG', city: 'Prague', country: 'Czechia', region: 'europe', factor: 1.22, hub: 'FRA' },
  { code: 'KRK', city: 'Kraków', country: 'Poland', region: 'europe', factor: 1.18, hub: 'FRA' },
  { code: 'BUD', city: 'Budapest', country: 'Hungary', region: 'europe', factor: 1.2, hub: 'MAD' },
  { code: 'VIE', city: 'Vienna', country: 'Austria', region: 'europe', factor: 1.15, hub: 'FRA' },
  { code: 'ATH', city: 'Athens', country: 'Greece', region: 'europe', factor: 1.25, hub: 'FCO' },
  { code: 'DUB', city: 'Dublin', country: 'Ireland', region: 'europe', factor: 1.12, hub: 'LIS' },
  { code: 'MIA', city: 'Miami', country: 'United States', region: 'north_america', factor: 0.9 },
  { code: 'MCO', city: 'Orlando', country: 'United States', region: 'north_america', factor: 0.95 },
  { code: 'JFK', city: 'New York', country: 'United States', region: 'north_america', factor: 1.05 },
  { code: 'CUN', city: 'Cancún', country: 'Mexico', region: 'north_america', factor: 0.92, hub: 'PTY' },
  { code: 'YYZ', city: 'Toronto', country: 'Canada', region: 'north_america', factor: 1.15, hub: 'JFK' },
  { code: 'EZE', city: 'Buenos Aires', country: 'Argentina', region: 'south_america', factor: 0.75 },
  { code: 'MVD', city: 'Montevideo', country: 'Uruguay', region: 'south_america', factor: 0.8 },
  { code: 'SCL', city: 'Santiago', country: 'Chile', region: 'south_america', factor: 0.95 },
  { code: 'BOG', city: 'Bogotá', country: 'Colombia', region: 'south_america', factor: 1.3, hub: 'PTY' },
  { code: 'NRT', city: 'Tokyo', country: 'Japan', region: 'asia', factor: 1.1, hub: 'IST' },
  { code: 'BKK', city: 'Bangkok', country: 'Thailand', region: 'asia', factor: 1.0, hub: 'DXB' },
  { code: 'DXB', city: 'Dubai', country: 'United Arab Emirates', region: 'asia', factor: 0.85 },
  { code: 'CPT', city: 'Cape Town', country: 'South Africa', region: 'africa', factor: 0.9, hub: 'JNB' },
  { code: 'CMN', city: 'Casablanca', country: 'Morocco', region: 'africa', factor: 0.85, hub: 'LIS' },
  { code: 'SYD', city: 'Sydney', country: 'Australia', region: 'oceania', factor: 1.0, hub: 'SCL' },
  { code: 'AKL', city: 'Auckland', country: 'New Zealand', region: 'oceania', factor: 1.05, hub: 'SCL' },
  { code: 'FLN', city: 'Florianópolis', country: 'Brazil', region: 'br', factor: 0.8 },
  { code: 'SSA', city: 'Salvador', country: 'Brazil', region: 'br', factor: 0.9 },
  { code: 'NAT', city: 'Natal', country: 'Brazil', region: 'br', factor: 0.95 },
  { code: 'REC', city: 'Recife', country: 'Brazil', region: 'br', factor: 0.9 },
  { code: 'FOR', city: 'Fortaleza', country: 'Brazil', region: 'br', factor: 0.95 },
  { code: 'GRU', city: 'São Paulo', country: 'Brazil', region: 'br', factor: 0.7 },
  { code: 'GIG', city: 'Rio de Janeiro', country: 'Brazil', region: 'br', factor: 0.75 },
  { code: 'BSB', city: 'Brasília', country: 'Brazil', region: 'br', factor: 0.85 },
  { code: 'POA', city: 'Porto Alegre', country: 'Brazil', region: 'br', factor: 0.9 },
];
const BY_CODE = new Map(MOCK_PLACES.map((p) => [p.code, p]));
const BASE_RT: Record<string, number> = { europe: 4200, north_america: 3600, south_america: 1300, asia: 6500, africa: 5000, oceania: 7500, br: 750 };
const KGMID_REGION: Record<string, RegionId | 'br'> = {
  '/m/02j9z': 'europe', '/m/059g4': 'north_america', '/m/06n3y': 'south_america', '/m/0j0k': 'asia',
  '/m/0dg3n1': 'africa', '/m/05nrg': 'oceania', '/m/015fr': 'br',
};
const LCC_EU = ['FR', 'U2', 'VY', 'W6'];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}
const addDays = (iso: string, d: number) => new Date(Date.parse(iso + 'T00:00:00Z') + d * 864e5).toISOString().slice(0, 10);

export interface MockOptions {
  /** Origin/region pairs that always come back empty (simulates a coverage gap). */
  emptyFor?: { origin: string; region: RegionId | 'br'; engine?: Engine }[];
  /** Fail every call (simulates an outage). */
  failAll?: boolean;
  today?: string;
  id?: string;
}

export class MockProvider implements FlightProvider {
  readonly id: string;
  readonly engines = new Set<Engine>(['explore', 'deals', 'flights']);
  calls: { engine: Engine; q: unknown }[] = [];

  constructor(private opts: MockOptions = {}) {
    this.id = opts.id ?? 'mock';
  }

  private today() {
    return this.opts.today ?? new Date().toISOString().slice(0, 10);
  }

  /** Round-trip price for a pair; anomalies are deterministic per pair+month. */
  static price(from: string, to: string, month: string): number {
    const p = BY_CODE.get(to);
    const o = BY_CODE.get(from);
    if (!p) return 3000;
    // Short hops inside one region are priced like domestic Brazil; inside Europe a bit higher.
    const sameRegion = !!o && o.region === p.region;
    let base = BASE_RT[sameRegion ? 'br' : p.region] * p.factor;
    if (sameRegion && p.region === 'europe') base = 900 * p.factor;
    const r = hash(`${from}-${to}-${month}`);
    const anomaly = r < 0.22 ? 0.52 + r : 0.85 + r * 0.3;
    return Math.round((base * anomaly) / 10) * 10;
  }

  private isEmpty(engine: Engine, origin: string, region: string) {
    return (this.opts.emptyFor ?? []).some((e) => e.origin === origin && e.region === region && (!e.engine || e.engine === engine));
  }

  async explore(q: ExploreQuery): Promise<ProviderResponse<FareObservation>> {
    this.calls.push({ engine: 'explore', q });
    if (this.opts.failAll) return { status: 'error', items: [], credits: 0, message: 'mock outage', dropped: 0, cached: false };
    const region = q.arrivalArea ? KGMID_REGION[q.arrivalArea] : undefined;
    const usable = q.origins.filter((o) => !this.isEmpty('explore', o, region ?? ''));
    if (!usable.length) return { status: 'empty', items: [], credits: 1, message: "Google Travel Explore hasn't returned any results for this query.", dropped: 0, cached: false };
    const items: FareObservation[] = [];
    const places = MOCK_PLACES.filter((p) => (region ? p.region === region : p.region !== 'br') && !q.origins.includes(p.code));
    for (const p of places) {
      // Cheapest origin among the group for this destination.
      const monthOffset = q.month === 0 ? 1 + Math.floor(hash(p.code + q.origins.join()) * 5) : 0;
      const depart = q.month === 0 ? addDays(this.today(), monthOffset * 30 + Math.floor(hash(p.code) * 20)) : monthDate(this.today(), q.month, hash(p.code));
      const m = depart.slice(0, 7);
      let best = { origin: usable[0], price: Infinity };
      for (const o of usable) { const pr = MockProvider.price(o, p.code, m); if (pr < best.price) best = { origin: o, price: pr }; }
      const price = q.tripType === 'one_way' ? Math.round(best.price * 0.6) : best.price;
      items.push({
        origin: q.origins.length === 1 ? q.origins[0] : null, origins: q.origins, dest: p.code, destName: p.city,
        country: null, countryName: p.country, departDate: depart, returnDate: q.tripType === 'round_trip' ? addDays(depart, 14) : null,
        price, typical: null, stops: p.hub ? 1 : 0, durationMin: p.hub ? 1200 : 640, airline: 'TP',
      });
    }
    return { status: classify(items.length, 0), items, credits: 1, dropped: 0, cached: false };
  }

  async deals(q: DealsQuery): Promise<ProviderResponse<FareObservation>> {
    this.calls.push({ engine: 'deals', q });
    if (this.opts.failAll) return { status: 'error', items: [], credits: 0, message: 'mock outage', dropped: 0, cached: false };
    const items: FareObservation[] = [];
    for (const p of MOCK_PLACES) {
      if (p.code === q.origin || this.isEmpty('deals', q.origin, p.region)) continue;
      if (hash(q.origin + p.code) > 0.55) continue; // deals lists only a subset
      const depart = addDays(this.today(), 20 + Math.floor(hash(q.origin + p.code + 'd') * 200));
      const full = MockProvider.price(q.origin, p.code, depart.slice(0, 7));
      const typical = Math.round(BASE_RT[p.region] * p.factor);
      const price = q.tripType === 'one_way' ? Math.round(full * 0.6) : full;
      if (price > typical * 0.95) continue; // deals engines only list below-average fares
      items.push({
        origin: q.origin, origins: [q.origin], dest: p.code, destName: p.city, country: null, countryName: p.country,
        departDate: depart, returnDate: q.tripType === 'round_trip' ? addDays(depart, 10) : null, price,
        typical: q.tripType === 'one_way' ? Math.round(typical * 0.6) : typical, stops: p.hub ? 1 : 0, durationMin: p.hub ? 1200 : 640, airline: 'LA',
      });
    }
    if (!items.length) return { status: 'empty', items: [], credits: 1, message: 'no deals', dropped: 0, cached: false };
    return { status: 'ok', items, credits: 1, dropped: 0, cached: false };
  }

  async flights(q: FlightsQuery): Promise<ProviderResponse<FlightsResult>> {
    this.calls.push({ engine: 'flights', q });
    if (this.opts.failAll) return { status: 'error', items: [], credits: 0, message: 'mock outage', dropped: 0, cached: false };
    if (q.bookingToken) return this.offers(q.bookingToken);
    if (q.departureToken) return this.returns(q);
    const leg = q.legs[0];
    // Like Google Flights with comma-separated airports: answer for the cheapest pair.
    let from = leg.from[0];
    let to = leg.to[0];
    for (const f of leg.from) for (const t of leg.to) {
      if (MockProvider.price(f, t, leg.date.slice(0, 7)) < MockProvider.price(from, to, leg.date.slice(0, 7))) { from = f; to = t; }
    }
    const fp = BY_CODE.get(from);
    const tp = BY_CODE.get(to);
    const sameRegion = !!fp && !!tp && fp.region === tp.region;
    const domestic = fp?.region === 'br' && tp?.region === 'br';
    const intraEu = fp?.region === 'europe' && tp?.region === 'europe';
    const rt = MockProvider.price(from, to, leg.date.slice(0, 7));
    const price = q.kind === 'round_trip' ? rt : Math.round(rt * 0.6);
    const hub = !sameRegion ? tp?.hub : undefined;
    const r = hash(from + to + leg.date);
    const dep = 14 * 60 + Math.floor(r * 8) * 30; // 14:00–17:30
    const segs: Segment[] = [];
    const carrier = domestic ? 'G3' : intraEu ? LCC_EU[Math.floor(r * LCC_EU.length)] : from === 'GRU' && hub === 'FRA' ? 'LH' : 'TP';
    const mk = (a: string, b: string, start: number, dur: number, c: string, n: number): Segment => ({
      from: a, to: b, fromName: a, toName: b, depart: stamp(leg.date, start), arrive: stamp(leg.date, start + dur),
      carrier: c, carrierName: c, flightNumber: `${c} ${n}`, durationMin: dur,
    });
    const longDur = domestic ? 200 : intraEu ? 180 : sameRegion ? 200 : 650;
    if (hub && hub !== from) {
      segs.push(mk(from, hub, dep, longDur, carrier, 500 + Math.floor(r * 400)));
      segs.push(mk(hub, to, dep + longDur + 130, 70 + Math.floor(r * 120), carrier, 1300 + Math.floor(r * 300)));
    } else {
      segs.push(mk(from, to, dep, longDur, carrier, 80 + Math.floor(r * 900)));
    }
    const total = segs.reduce((s, x) => s + x.durationMin, 0) + (segs.length > 1 ? 130 : 0);
    const opt: FlightOption = {
      segments: segs, price, totalDurationMin: total,
      // Like Google Flights: a round-trip outbound leads to its return flights, everything else to booking offers.
      bookingToken: q.kind === 'round_trip' ? null : `mock|${segs.map((x) => x.carrier).join(',')}|${segs.map((x) => x.flightNumber).join(',')}|${price}`,
      departureToken: q.kind === 'round_trip' ? `mock|${from}|${to}|${q.returnDate}|${price}` : null,
      layovers: segs.length > 1 ? [{ airport: hub!, minutes: 130, overnight: false }] : [],
    };
    const typical = Math.round(BASE_RT[tp?.region ?? 'europe'] * (tp?.factor ?? 1) * (q.kind === 'round_trip' ? 1 : 0.6));
    // A month of earlier prices wandering around today's.
    const history = Array.from({ length: 30 }, (_, i): [string, number] => [addDays(this.today(), i - 29), Math.round(price * (i === 29 ? 1 : 0.92 + hash(from + to + i) * 0.2))]);
    return { status: 'ok', items: [{ options: [opt], typicalRange: [Math.round(typical * 0.9), Math.round(typical * 1.1)], insights: { lowest: price, level: 'typical', history } }], credits: 1, dropped: 0, cached: false };
  }

  /** Return flights for a round-trip outbound (departureToken). The price stays the round-trip price. */
  private async returns(q: FlightsQuery): Promise<ProviderResponse<FlightsResult>> {
    const [, from, to, back, price] = q.departureToken!.split('|');
    const r = await this.flights({ ...q, kind: 'one_way', legs: [{ from: [to], to: [from], date: back }], returnDate: undefined, departureToken: undefined });
    for (const o of r.items[0]?.options ?? []) {
      o.price = Number(price);
      o.bookingToken = `mock|${o.segments.map((x) => x.carrier).join(',')}|${o.segments.map((x) => x.flightNumber).join(',')}|${price}`;
    }
    return { ...r, credits: 1 };
  }

  /** Who sells it: the airline, and an agency a little dearer. */
  private offers(token: string): ProviderResponse<FlightsResult> {
    const [, carriers, flights, price] = token.split('|');
    const p = Number(price);
    const offers: BookingOffer[] = [
      { seller: carriers.split(',')[0], airline: true, price: p, title: 'Economy', flights: flights.split(','), request: { url: 'https://example.com/book', postData: `itinerary=${encodeURIComponent(flights)}` }, part: 'together' },
      { seller: 'Mock Travel', airline: false, price: Math.round(p * 1.03), title: null, flights: flights.split(','), request: { url: 'https://example.com/agency', postData: null }, part: 'together' },
    ];
    return { status: 'ok', items: [{ options: [], typicalRange: null, offers }], credits: 1, dropped: 0, cached: false };
  }
}

function stamp(date: string, minutes: number): string {
  const d = new Date(Date.parse(date + 'T00:00:00Z') + minutes * 6e4);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

function monthDate(today: string, month: number, r: number): string {
  const y = Number(today.slice(0, 4));
  const curM = Number(today.slice(5, 7));
  const year = month >= curM ? y : y + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(3 + Math.floor(r * 24)).padStart(2, '0')}`;
}
