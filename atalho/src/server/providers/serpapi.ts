// SerpApi adapter: google_travel_explore (Stage 1), google_flights_deals
// (Stage 1), google_flights (Stage 3 only).
// Parameters checked against serpapi.com docs, Dec 2026:
//   explore: departure_id (comma-separated ok), arrival_area_id (region kgmid),
//            arrival_id, month (0 = next 6 months), travel_duration, type (1 RT, 2 OW)
//   deals:   departure_id, type, outbound_date ("start,end" range)
//   flights: departure_id, arrival_id, outbound_date, return_date, type (1/2/3),
//            multi_city_json, bags, adults; response best_flights/other_flights/price_insights

import type { BookingOffer, Engine } from '../../shared/types';
import { countryIso } from '../../shared/countries';
import { addDays } from '../../shared/dates';
import { type PriceInsights,
  classify,
  defaultHttpGet,
  type DealsQuery,
  type ExploreQuery,
  type FareObservation,
  type FlightOption,
  type FlightProvider,
  type FlightsQuery,
  type FlightsResult,
  type HttpGet,
  type ProviderResponse,
} from './types';

const BASE = 'https://serpapi.com/search.json';
/** SerpApi's message when Google returns nothing. A coverage signal, not "no flights". */
const EMPTY_RE = /hasn't returned any results|no results|returned no results/i;

type Raw = Record<string, any>;

/** Nights for SerpApi's travel_duration values: weekend, one week, two weeks. */
const TRIP_DAYS: Record<number, number> = { 1: 2, 2: 7, 3: 14 };

export interface SerpApiOptions {
  apiKey: string;
  gl: string;
  hl: string;
  timeoutMs: number;
  creditsPerSearch: Record<Engine, number>;
  http?: HttpGet;
}

/** Google's price_insights. Anything malformed is left out: it must not fail a search. */
function parseInsights(raw: unknown): { typicalRange: [number, number] | null; insights: PriceInsights | null } {
  const p = (raw ?? {}) as { lowest_price?: unknown; price_level?: unknown; typical_price_range?: unknown; price_history?: unknown };
  const price = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  const tr = Array.isArray(p.typical_price_range) ? p.typical_price_range : [];
  const low = price(tr[0]);
  const high = price(tr[tr.length - 1]);
  const typicalRange: [number, number] | null = low != null && high != null ? [low, high] : null;
  const history = (Array.isArray(p.price_history) ? p.price_history : []).flatMap((point): [string, number][] => {
    const [at, value] = Array.isArray(point) ? point : [];
    const amount = price(value);
    // Seconds since 1970, at local midnight: round to the nearest day.
    if (typeof at !== 'number' || !(at > 0 && at < 1e11) || amount == null) return [];
    return [[new Date((at + 43_200) * 1000).toISOString().slice(0, 10), amount]];
  });
  const lowest = price(p.lowest_price);
  const level = typeof p.price_level === 'string' ? p.price_level : null;
  const any = history.length || typicalRange || level || lowest != null;
  return { typicalRange, insights: any ? { lowest, level, history } : null };
}

export class SerpApiProvider implements FlightProvider {
  readonly id = 'serpapi';
  readonly engines = new Set<Engine>(['explore', 'deals', 'flights']);
  private http: HttpGet;

  constructor(private opts: SerpApiOptions) {
    this.http = opts.http ?? defaultHttpGet;
  }

  private async call(engine: Engine, params: Record<string, string | number | undefined>) {
    const qs = new URLSearchParams();
    const name = { explore: 'google_travel_explore', deals: 'google_flights_deals', flights: 'google_flights' }[engine];
    qs.set('engine', name);
    qs.set('gl', this.opts.gl);
    qs.set('hl', this.opts.hl);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
    qs.set('api_key', this.opts.apiKey);
    const credits = this.opts.creditsPerSearch[engine];
    let body: Raw;
    try {
      const res = await this.http(`${BASE}?${qs}`, this.opts.timeoutMs);
      body = (await res.json()) as Raw;
      if (res.status >= 400) {
        const msg = String(body?.error ?? `HTTP ${res.status}`);
        // SerpApi answers some empty searches with an error string; keep them apart from real failures.
        if (res.status < 500 && EMPTY_RE.test(msg)) return { body: null, credits, status: 'empty' as const, message: msg };
        // Failed searches are not billed by SerpApi.
        return { body: null, credits: 0, status: 'error' as const, message: msg };
      }
    } catch (e) {
      return { body: null, credits: 0, status: 'error' as const, message: (e as Error).message };
    }
    if (body.error) {
      const msg = String(body.error);
      return EMPTY_RE.test(msg)
        ? { body: null, credits, status: 'empty' as const, message: msg }
        : { body: null, credits: 0, status: 'error' as const, message: msg };
    }
    if (body.search_metadata?.status && body.search_metadata.status !== 'Success') {
      return { body: null, credits: 0, status: 'error' as const, message: `search status ${body.search_metadata.status}` };
    }
    return { body, credits, status: 'ok' as const, message: undefined };
  }

  async explore(q: ExploreQuery): Promise<ProviderResponse<FareObservation>> {
    const r = await this.call('explore', {
      departure_id: q.origins.join(','),
      arrival_area_id: q.arrivalArea,
      arrival_id: q.arrival,
      month: q.month,
      travel_duration: q.tripType === 'round_trip' ? q.travelDuration : undefined,
      type: q.tripType === 'round_trip' ? 1 : 2,
      currency: q.currency,
    });
    if (!r.body) return { status: r.status, items: [], credits: r.credits, message: r.message, dropped: 0, cached: false };
    const items: FareObservation[] = [];
    let dropped = 0;
    const why = discards();
    for (const d of (r.body.destinations ?? []) as Raw[]) {
      const price = num(d.flight_price);
      const dest = d.destination_airport?.code;
      if (price == null || !dest || !d.start_date) { dropped++; why.add(d, { price: price == null, airport: !dest, date: !d.start_date }); continue; }
      items.push({
        origin: q.origins.length === 1 ? q.origins[0] : null,
        origins: q.origins,
        dest,
        destName: String(d.name ?? dest),
        country: countryIso(d.country),
        countryName: d.country ?? null,
        departDate: d.start_date,
        returnDate: d.end_date ?? d.return_date ?? (q.tripType === 'round_trip' ? addDays(d.start_date, TRIP_DAYS[q.travelDuration] ?? 7) : null),
        price,
        typical: null,
        stops: num(d.number_of_stops),
        durationMin: num(d.flight_duration),
        airline: d.airline_code ?? d.airline ?? null,
      });
    }
    return { status: classify(items.length, dropped), items, credits: r.credits, dropped, cached: false, message: why.text() };
  }

  async deals(q: DealsQuery): Promise<ProviderResponse<FareObservation>> {
    const r = await this.call('deals', {
      departure_id: q.origin,
      type: q.tripType === 'round_trip' ? 1 : 2,
      outbound_date: q.outboundRange?.join(','),
      currency: q.currency,
    });
    if (!r.body) return { status: r.status, items: [], credits: r.credits, message: r.message, dropped: 0, cached: false };
    const items: FareObservation[] = [];
    let dropped = 0;
    const why = discards();
    for (const d of (r.body.deals ?? []) as Raw[]) {
      const price = num(d.price);
      const dest = d.arrival_airport_code;
      if (price == null || !dest || !d.outbound_date) { dropped++; why.add(d, { price: price == null, airport: !dest, date: !d.outbound_date }); continue; }
      items.push({
        origin: d.departure_airport_code ?? q.origin,
        origins: [q.origin],
        dest,
        destName: String(d.name ?? dest),
        country: countryIso(d.country),
        countryName: d.country ?? null,
        departDate: d.outbound_date,
        returnDate: d.return_date ?? null,
        price,
        typical: num(d.average_price),
        stops: num(d.stops),
        durationMin: num(d.flight_duration),
        airline: d.airline_code ?? d.airline ?? null,
      });
    }
    return { status: classify(items.length, dropped), items, credits: r.credits, dropped, cached: false, message: why.text() };
  }

  async flights(q: FlightsQuery): Promise<ProviderResponse<FlightsResult>> {
    const params: Record<string, string | number | undefined> = { currency: q.currency, bags: q.bags, adults: q.adults };
    if (q.kind === 'multi_city') {
      params.type = 3;
      params.multi_city_json = JSON.stringify(q.legs.map((l) => ({ departure_id: l.from.join(','), arrival_id: l.to.join(','), date: l.date })));
    } else {
      const l = q.legs[0];
      params.type = q.kind === 'round_trip' ? 1 : 2;
      params.departure_id = l.from.join(',');
      params.arrival_id = l.to.join(',');
      params.outbound_date = l.date;
      params.return_date = q.kind === 'round_trip' ? q.returnDate : undefined;
    }
    if (q.bookingToken) params.booking_token = q.bookingToken;
    else if (q.departureToken) params.departure_token = q.departureToken;
    const r = await this.call('flights', params);
    if (!r.body) return { status: r.status, items: [], credits: r.credits, message: r.message, dropped: 0, cached: false };
    if (q.bookingToken) {
      const { offers, dropped } = parseBookingOptions(r.body.booking_options);
      return { status: classify(offers.length, dropped), items: offers.length ? [{ options: [], typicalRange: null, offers }] : [], credits: r.credits, dropped, cached: false };
    }
    const options: FlightOption[] = [];
    let dropped = 0;
    for (const o of [...(r.body.best_flights ?? []), ...(r.body.other_flights ?? [])] as Raw[]) {
      const price = num(o.price);
      if (price == null || !Array.isArray(o.flights) || o.flights.length === 0) { dropped++; continue; }
      options.push({
        price,
        totalDurationMin: num(o.total_duration) ?? 0,
        bookingToken: o.booking_token ?? null,
        departureToken: o.departure_token ?? null,
        layovers: ((o.layovers ?? []) as Raw[]).map((l) => ({ airport: l.id, minutes: num(l.duration) ?? 0, overnight: !!l.overnight })),
        segments: (o.flights as Raw[]).map((s) => {
          const fn = String(s.flight_number ?? '');
          return {
            from: s.departure_airport?.id,
            to: s.arrival_airport?.id,
            fromName: s.departure_airport?.name ?? '',
            toName: s.arrival_airport?.name ?? '',
            depart: s.departure_airport?.time,
            arrive: s.arrival_airport?.time,
            carrier: fn.split(' ')[0] || '',
            carrierName: s.airline ?? '',
            flightNumber: fn,
            durationMin: num(s.duration) ?? 0,
          };
        }),
      });
    }
    const { typicalRange, insights } = parseInsights(r.body.price_insights);
    const status = classify(options.length, dropped);
    return { status, items: options.length ? [{ options, typicalRange, ...(insights && { insights }) }] : [], credits: r.credits, dropped, cached: false };
  }
}

function num(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** booking_options → offers. A seller selling each direction separately gives a departing and a returning offer. */
export function parseBookingOptions(raw: unknown): { offers: BookingOffer[]; dropped: number } {
  const offers: BookingOffer[] = [];
  let dropped = 0;
  for (const b of (Array.isArray(raw) ? raw : []) as Raw[]) {
    const parts: [BookingOffer['part'], Raw | undefined][] = b.separate_tickets ? [['departing', b.departing], ['returning', b.returning]] : [['together', b.together]];
    for (const [part, x] of parts) {
      if (!x) continue;
      const price = num(x.price);
      if (price == null || !x.book_with) { dropped++; continue; }
      const url = typeof x.booking_request?.url === 'string' ? x.booking_request.url : '';
      offers.push({
        seller: String(x.book_with), airline: !!x.airline, price, title: x.option_title ? String(x.option_title) : null,
        flights: Array.isArray(x.marketed_as) ? x.marketed_as.map(String) : [],
        // Only https links: this ends up as a form action or link in the browser.
        request: url.startsWith('https://') ? { url, postData: typeof x.booking_request.post_data === 'string' ? x.booking_request.post_data : null } : null,
        part,
      });
    }
  }
  return { offers, dropped };
}

/** Counts what was missing from discarded results, with the field names of one, for the log. */
function discards() {
  const missing: Record<string, number> = {};
  let fields = '';
  return {
    add(item: Raw, lacks: Record<string, boolean>) {
      fields ||= Object.keys(item).join(',');
      for (const [k, v] of Object.entries(lacks)) if (v) missing[k] = (missing[k] ?? 0) + 1;
    },
    text: () => (fields ? `discarded, missing ${Object.entries(missing).map(([k, n]) => `${k}:${n}`).join(' ')}; fields of one: ${fields}` : undefined),
  };
}
