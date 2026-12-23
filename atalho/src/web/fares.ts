import type { DealCard, FareRow } from '../shared/types';
import { plain } from './AirportPicker';
import { city, country } from './i18n';

export type FareSort = 'price' | 'discount';

export interface FareListFilter {
  search: string;
  country: string;
  maxPrice: number | null;
  dealsOnly: boolean;
  directOnly: boolean;
  sort: FareSort;
}

export const NO_FILTER: FareListFilter = { search: '', country: '', maxPrice: null, dealsOnly: false, directOnly: false, sort: 'price' };

/** Airports to offer a Google Flights search from: the fare's own, or the likely ones when the scan didn't say. */
export function flightOrigins(f: { from: string | null; origins: string[] }, airports: string[] | 'any'): string[] {
  if (f.from) return [f.from];
  const mine = airports === 'any' ? f.origins : f.origins.filter((o) => airports.includes(o));
  return mine.length ? mine : f.origins;
}

/** One group per destination, in the order its best fare appears; fares keep their order. */
export function byDestination(list: FareRow[]): { code: string; fares: FareRow[] }[] {
  const groups = new Map<string, FareRow[]>();
  for (const f of list) {
    const g = groups.get(f.code);
    if (g) g.push(f);
    else groups.set(f.code, [f]);
  }
  return [...groups].map(([code, fares]) => ({ code, fares }));
}

/** A cached lead is never called a deal until it has been confirmed. */
export const isDeal = (f: Pick<FareRow, 'cached' | 'pctBelow'>, minPctBelow: number) => !f.cached && f.pctBelow >= minPctBelow;

export function filterFares(fares: FareRow[], x: FareListFilter, minPctBelow: number): FareRow[] {
  const q = plain(x.search.trim());
  return fares
    .filter((f) => (!q || plain(`${f.city} ${f.country} ${city(f.city)} ${country(f.country)}`).includes(q) || plain(f.code).startsWith(q))
      && (!x.country || f.country === x.country)
      && (x.maxPrice == null || f.price <= x.maxPrice)
      && (!x.dealsOnly || isDeal(f, minPctBelow))
      && (!x.directOnly || f.stops === 0))
    .sort((a, b) => (x.sort === 'discount' ? b.pctBelow - a.pctBelow : 0) || a.price - b.price);
}

/** Whether a usual price is this route's own, or only an average for the whole region. */
export type Usual = 'own' | 'average';
export const usualOf = (source: FareRow['usualSource'] | DealCard['baselineSource']): Usual =>
  (source === 'history' || source === 'provider' || source === 'route_history' || source === 'provider_typical' ? 'own' : 'average');

/**
 * A fare against what it usually costs. The usual price is crossed out only when it is this
 * route's own and the fare beats it: a regional average was never the price of this trip.
 */
export function versusUsual(price: number, baseline: number, usual: Usual) {
  const pct = baseline > 0 ? Math.round((1 - price / baseline) * 100) : 0;
  const direction = pct > 0 ? 'under' as const : pct < 0 ? 'over' as const : 'same' as const;
  return { direction, amount: Math.abs(Math.round(baseline) - Math.round(price)), crossOut: usual === 'own' && direction === 'under' };
}
