import type { ComparisonOut, DealCard, FeedResponse, HealthResponse, RegionId, TripType, UserPrefs, WindowMonths } from '../shared/types';

export type Feed = FeedResponse & { notice: string | null };
export interface Meta {
  regions: { id: RegionId; name: string }[];
  airports: { code: string; city: string; tier: 'hub' | 'regional' }[];
  windows: WindowMonths[];
  providers: string[];
}
export type Recheck =
  | { state: 'unchanged'; price: number }
  | { state: 'price_changed'; before: number; after: number; typical: number; route: string }
  | { state: 'expired'; before: number; alternatives: { id: string; name: string; route: string; price: number; tag: string }[] }
  | { state: 'unavailable'; message: string };

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export interface FeedQuery { region: RegionId; airports: string[] | 'any'; window: WindowMonths; trip: TripType; sep: boolean }
const qs = (q: FeedQuery) => new URLSearchParams({ region: q.region, airports: q.airports === 'any' ? 'any' : q.airports.join(','), window: String(q.window), trip: q.trip, sep: q.sep ? '1' : '0' });

export const api = {
  meta: () => fetch('/api/meta').then(j<Meta>),
  prefs: () => fetch('/api/prefs').then(j<UserPrefs>),
  savePrefs: (p: Partial<UserPrefs>) => fetch('/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) }).then(j<UserPrefs>),
  feed: (q: FeedQuery) => fetch(`/api/feed?${qs(q)}`).then(j<Feed>),
  retry: (q: FeedQuery) => fetch(`/api/feed/retry?${qs(q)}`, { method: 'POST' }).then(j<{ status: string; provider: string | null; deals: number }>),
  deal: (id: string) => fetch(`/api/deals/${id}`).then(j<{ card: DealCard; comparison: ComparisonOut; status: 'live' | 'expired' }>),
  recheck: (id: string) => fetch(`/api/deals/${id}/recheck`, { method: 'POST' }).then(j<Recheck>),
  health: () => fetch('/api/health').then(j<HealthResponse>),
  notifications: () => fetch('/api/notifications').then(j<{ id: number; at: string; dealId: string; title: string; body: string }[]>),
};
