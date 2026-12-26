// Travelpayouts (Aviasales Data API): free, cached fares that people found on
// Aviasales in roughly the last two days. One call per Brazilian airport gives
// the cheapest round trip to every destination, with the real airports and a
// link. These are leads, not live prices: Stage 3 confirms before a deal shows.

import type { Engine } from '../../shared/types';
import { classify, defaultHttpGet, type DealsQuery, type FareObservation, type FlightProvider, type HttpGet, type ProviderResponse } from './types';

const API = 'https://api.travelpayouts.com';
const SITE = 'https://www.aviasales.com';
/** Keep trips comparable with the Google searches: no overnight hops or months-long stays. */
const MIN_NIGHTS = 3;
const MAX_NIGHTS = 30;

interface Place { city: string; country: string | null; flies?: boolean }

export class TravelpayoutsProvider implements FlightProvider {
  readonly id = 'travelpayouts';
  readonly engines: ReadonlySet<Engine> = new Set<Engine>(['deals']);
  /** Costs no search credits and is only used when asked for by name. */
  readonly free = true;
  private http: HttpGet;
  private places: { at: number; load: Promise<Map<string, Place>> } | null = null;

  constructor(private opts: { token: string; market: string; timeoutMs: number; http?: HttpGet; now?: () => number }) {
    this.http = opts.http ?? defaultHttpGet;
  }

  async deals(q: DealsQuery): Promise<ProviderResponse<FareObservation>> {
    const fail = (message: string): ProviderResponse<FareObservation> => ({ status: 'error', items: [], credits: 0, dropped: 0, cached: false, message });
    const qs = new URLSearchParams({
      origin: q.origin, currency: q.currency.toLowerCase(), market: this.opts.market, one_way: String(q.tripType === 'one_way'),
      unique: 'true', sorting: 'price', direct: 'false', limit: '1000', page: '1',
    });
    let data: unknown[];
    let places: Map<string, Place>;
    try {
      const res = await this.http(`${API}/aviasales/v3/prices_for_dates?${qs}`, this.opts.timeoutMs, { 'x-access-token': this.opts.token });
      // It refuses airports it has no flights for: that is no fares, not a fault.
      if (res.status === 400 && !(await this.loadPlaces()).get(q.origin)?.flies) {
        return { status: 'empty', items: [], credits: 0, dropped: 0, cached: false, message: `Aviasales doesn't cover ${q.origin}` };
      }
      if (res.status !== 200) return fail(`Aviasales answered HTTP ${res.status}`);
      const body = (await res.json()) as { success?: boolean; data?: unknown; error?: unknown };
      if (body.success === false || !Array.isArray(body.data)) return fail(`Aviasales: ${String(body.error ?? 'unexpected answer')}`);
      data = body.data;
      places = await this.loadPlaces();
    } catch (e) {
      return fail(`Aviasales: ${(e as Error).message}`);
    }

    const items: FareObservation[] = [];
    let dropped = 0;
    for (const raw of data as Record<string, unknown>[]) {
      const item = toFare(raw, q, places);
      if (item) items.push(item);
      else dropped++;
    }
    return { status: classify(items.length, dropped), items, credits: 0, dropped, cached: false };
  }

  /** Airport and city names and countries, refreshed daily. */
  private loadPlaces(): Promise<Map<string, Place>> {
    const now = (this.opts.now ?? Date.now)();
    if (this.places && now - this.places.at < 864e5) return this.places.load;
    const get = async (name: string) => {
      const res = await this.http(`${API}/data/en/${name}.json`, 60_000);
      if (res.status !== 200) throw new Error(`${name} list answered HTTP ${res.status}`);
      return (await res.json()) as { code: string; city_code?: string; country_code?: string; flightable?: boolean; name?: string; name_translations?: { en?: string } }[];
    };
    const load = Promise.all([get('cities'), get('airports')]).then(([cities, airports]) => {
      const out = new Map<string, Place>();
      const name = (x: { name?: string; name_translations?: { en?: string }; code: string }) => x.name_translations?.en ?? x.name ?? x.code;
      for (const c of cities) out.set(c.code, { city: name(c), country: c.country_code ?? null });
      // An airport is shown under its city's name; its code wins over a city with the same code.
      for (const a of airports) {
        const city = a.city_code ? out.get(a.city_code) : undefined;
        out.set(a.code, { city: city?.city ?? name(a), country: a.country_code ?? city?.country ?? null, flies: a.flightable });
      }
      return out;
    });
    this.places = { at: now, load };
    load.catch(() => { this.places = null; });
    return load;
  }
}

const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Only links that stay on Aviasales. */
function siteLink(path: string | null): string | null {
  if (!path || !path.startsWith('/')) return null;
  const url = new URL(path, SITE);
  return url.origin === SITE ? url.href : null;
}

function toFare(r: Record<string, unknown>, q: DealsQuery, places: Map<string, Place>): FareObservation | null {
  const price = count(r.price);
  const origin = text(r.origin_airport);
  const dest = text(r.destination_airport) ?? text(r.destination);
  const departDate = text(r.departure_at)?.slice(0, 10);
  const returnDate = q.tripType === 'one_way' ? null : text(r.return_at)?.slice(0, 10) ?? null;
  if (price == null || price <= 0 || !origin || !dest || !departDate || (q.tripType === 'round_trip' && !returnDate)) return null;
  if (returnDate) {
    const nights = (Date.parse(returnDate) - Date.parse(departDate)) / 864e5;
    if (nights < MIN_NIGHTS || nights > MAX_NIGHTS) return null;
  }
  const place = places.get(dest) ?? places.get(text(r.destination) ?? '');
  if (!place) return null;
  const transfers = count(r.transfers);
  const back = count(r.return_transfers);
  return {
    origin, origins: [q.origin], dest, destName: place.city, country: place.country, countryName: null, departDate, returnDate, price,
    typical: null, stops: transfers == null ? null : Math.max(transfers, back ?? 0), durationMin: count(r.duration_to), airline: text(r.airline),
    link: siteLink(text(r.link)),
  };
}
