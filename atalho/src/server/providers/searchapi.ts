// SearchAPI.io adapter: fallback for Stage 1 (explore + deals) and for gap
// recovery. Disabled unless SEARCHAPI_KEY is set.
// Parameters from searchapi.io docs, Dec 2026. Parts of those pages were only
// partly readable; the fields marked "verify" should be confirmed in the
// SearchAPI playground before relying on this adapter in production.

import type { Engine } from '../../shared/types';
import { countryIso } from '../../shared/countries';
import {
  classify,
  defaultHttpGet,
  type DealsQuery,
  type ExploreQuery,
  type FareObservation,
  type FlightProvider,
  type HttpGet,
  type ProviderResponse,
} from './types';

const BASE = 'https://www.searchapi.io/api/v1/search';
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
type Raw = Record<string, any>;

export interface SearchApiOptions {
  apiKey: string;
  gl: string;
  hl: string;
  timeoutMs: number;
  creditsPerSearch: Record<Engine, number>;
  http?: HttpGet;
}

export class SearchApiProvider implements FlightProvider {
  readonly id = 'searchapi';
  readonly engines = new Set<Engine>(['explore', 'deals']);
  private http: HttpGet;

  constructor(private opts: SearchApiOptions) {
    this.http = opts.http ?? defaultHttpGet;
  }

  private async call(engine: 'google_travel_explore' | 'google_flights_deals', params: Record<string, string | number | undefined>, credits: number) {
    const qs = new URLSearchParams({ engine, gl: this.opts.gl, hl: this.opts.hl });
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
    qs.set('api_key', this.opts.apiKey);
    try {
      const res = await this.http(`${BASE}?${qs}`, this.opts.timeoutMs);
      const body = (await res.json()) as Raw;
      if (res.status >= 400 || body?.error) return { body: null, credits: 0, message: String(body?.error ?? `HTTP ${res.status}`) };
      return { body, credits, message: undefined };
    } catch (e) {
      return { body: null, credits: 0, message: (e as Error).message };
    }
  }

  async explore(q: ExploreQuery): Promise<ProviderResponse<FareObservation>> {
    // SearchAPI takes one departure; use the first and let the caller fan out if needed.
    const origin = q.origins[0];
    const length = q.travelDuration === 1 ? 'weekend' : q.travelDuration === 3 ? 'two_week_trip' : 'one_week_trip';
    const time_period = q.month === 0
      ? `${length}_in_the_next_six_months` // verify
      : `${length}_in_${MONTHS[q.month - 1]}`; // verify
    const r = await this.call('google_travel_explore', {
      departure_id: origin,
      arrival_id: q.arrivalArea ?? q.arrival,
      time_period,
      currency: q.currency,
      travel_mode: 'flights_only',
    }, this.opts.creditsPerSearch.explore);
    if (!r.body) return { status: 'error', items: [], credits: 0, message: r.message, dropped: 0, cached: false };
    const items: FareObservation[] = [];
    let dropped = 0;
    for (const d of (r.body.destinations ?? []) as Raw[]) {
      const f = d.flight;
      if (!f || f.price == null || !f.airport_code || !d.outbound_date) { dropped++; continue; }
      items.push({
        origin, origins: [origin], dest: f.airport_code, destName: d.name ?? f.city ?? f.airport_code,
        country: countryIso(d.country), countryName: d.country ?? null,
        departDate: d.outbound_date, returnDate: d.return_date ?? null, price: Number(f.price), typical: null,
        stops: f.stops ?? null, durationMin: f.flight_duration_minutes ?? null, airline: f.airline_code ?? null,
      });
    }
    return { status: classify(items.length, dropped), items, credits: r.credits, dropped, cached: false };
  }

  async deals(q: DealsQuery): Promise<ProviderResponse<FareObservation>> {
    const r = await this.call('google_flights_deals', {
      departure_id: q.origin,
      flight_type: q.tripType, // verify: round_trip | one_way
      outbound_date_start: q.outboundRange?.[0],
      outbound_date_end: q.outboundRange?.[1],
      currency: q.currency,
    }, this.opts.creditsPerSearch.deals);
    if (!r.body) return { status: 'error', items: [], credits: 0, message: r.message, dropped: 0, cached: false };
    const items: FareObservation[] = [];
    let dropped = 0;
    for (const d of (r.body.deals ?? []) as Raw[]) {
      const dest = d.destination?.airport_code;
      if (d.price == null || !dest || !d.outbound_date) { dropped++; continue; }
      items.push({
        origin: d.origin?.airport_code ?? q.origin, origins: [q.origin], dest, destName: d.destination?.name ?? dest,
        country: countryIso(d.destination?.country), countryName: d.destination?.country ?? null,
        departDate: d.outbound_date, returnDate: d.return_date ?? null, price: Number(d.price),
        typical: d.typical_price != null ? Number(d.typical_price) : null,
        stops: d.stops ?? null, durationMin: d.flight_duration ?? null, airline: d.airline_code ?? null,
      });
    }
    return { status: classify(items.length, dropped), items, credits: r.credits, dropped, cached: false };
  }
}
