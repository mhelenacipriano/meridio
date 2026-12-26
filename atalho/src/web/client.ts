/// <reference types="vite/client" />
import type { TripLength } from '../shared/dates';
import type { BookingResponse, CompareResponse, ComparisonOut, DealCard, FeedResponse, HealthResponse, RegionId, TripType, UserPrefs, WindowMonths } from '../shared/types';

export type Feed = FeedResponse & { notice: string | null };
export interface Meta {
  regions: { id: RegionId; name: string }[];
  airports: { code: string; city: string; tier: 'hub' | 'regional' | 'other' }[];
  windows: WindowMonths[];
  /** A deal is at least this share below its usual price. */
  minPctBelow: number;
  /** The only trip type discovery searches. */
  tripType: 'round_trip' | 'one_way';
  /** Trip types with fares to list. Missing from an API that hasn't been updated yet. */
  tripTypes?: ('round_trip' | 'one_way')[];
  providers: string[];
  /** A Skyscanner second opinion is available. */
  compare: boolean;
}
export type Recheck =
  | { state: 'unchanged'; price: number }
  | { state: 'price_changed'; before: number; after: number; typical: number; route: string }
  | { state: 'expired'; before: number; alternatives: { id: string; name: string; route: string; price: number; tag: string }[] }
  | { state: 'unavailable'; message: string };

// Production builds (VITE_API_PROXY=1, see .env.production) call the Vercel
// function api/proxy.ts, which adds the API token server-side. The whole API
// path, query included, travels as one parameter so nothing depends on how
// the host rewrites URLs.
const VIA_PROXY = import.meta.env.VITE_API_PROXY === '1';
export const apiUrl = (path: string) => (VIA_PROXY ? `/api/proxy?u=${encodeURIComponent(path)}` : path);

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export interface FeedQuery { region: RegionId; airports: string[] | 'any'; window: WindowMonths; trip: TripType; sep: boolean; nights?: TripLength }
const lengthParams = (n?: TripLength) => ({ ...(n?.min ? { minNights: String(n.min) } : {}), ...(n?.max ? { maxNights: String(n.max) } : {}) });
const qs = (q: FeedQuery) => new URLSearchParams({ region: q.region, airports: q.airports === 'any' ? 'any' : q.airports.join(','), window: String(q.window), trip: q.trip, sep: q.sep ? '1' : '0', ...lengthParams(q.nights) });

export const api = {
  meta: () => fetch(apiUrl('/api/meta')).then(j<Meta>),
  prefs: () => fetch(apiUrl('/api/prefs')).then(j<UserPrefs>),
  savePrefs: (p: Partial<UserPrefs>) => fetch(apiUrl('/api/prefs'), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) }).then(j<UserPrefs>),
  feed: (q: FeedQuery) => fetch(apiUrl(`/api/feed?${qs(q)}`)).then(j<Feed>),
  retry: (q: FeedQuery) => fetch(apiUrl(`/api/feed/retry?${qs(q)}`), { method: 'POST' }).then(j<{ status: string; provider: string | null; deals: number }>),
  deal: (id: string) => fetch(apiUrl(`/api/deals/${id}`)).then(j<{ card: DealCard; comparison: ComparisonOut; status: 'live' | 'expired' }>),
  recheck: (id: string) => fetch(apiUrl(`/api/deals/${id}/recheck`), { method: 'POST' }).then(j<Recheck>),
  booking: (id: string, kind: string) => fetch(apiUrl(`/api/deals/${id}/booking?strategy=${encodeURIComponent(kind)}`), { method: 'POST' }).then(j<BookingResponse>),
  /** `dates` asks for that exact trip rather than the cheapest one to the destination. */
  checkFare: (code: string, airports: string[] | 'any', window: WindowMonths, dates?: { departDate: string; returnDate: string | null }, nights?: TripLength, trip: TripType = 'round_trip') =>
    fetch(apiUrl(`/api/gateways/${code}/check?airports=${airports === 'any' ? 'any' : airports.join(',')}&window=${window}${dates ? `&depart=${dates.departDate}${dates.returnDate ? `&return=${dates.returnDate}` : ''}` : ''}&${new URLSearchParams({ trip, ...lengthParams(nights) })}`), { method: 'POST' })
      .then(j<{ state: 'deal'; dealId: string; credits: number } | { state: 'unavailable'; message: string }>),
  compare: (t: { from: string; to: string; departDate: string; returnDate: string }) =>
    fetch(apiUrl(`/api/compare?from=${t.from}&to=${t.to}&depart=${t.departDate}&return=${t.returnDate}`), { method: 'POST' }).then(j<CompareResponse>),
  health: () => fetch(apiUrl('/api/health')).then(j<HealthResponse>),
  notifications: () => fetch(apiUrl('/api/notifications')).then(j<{ id: number; at: string; dealId: string; title: string; body: string }[]>),
};
