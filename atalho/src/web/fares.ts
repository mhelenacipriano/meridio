import type { FareRow } from '../shared/types';
import { plain } from './AirportPicker';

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
export const isDeal = (f: FareRow, minPctBelow: number) => !f.cached && f.pctBelow >= minPctBelow;

export function filterFares(fares: FareRow[], x: FareListFilter, minPctBelow: number): FareRow[] {
  const q = plain(x.search.trim());
  return fares
    .filter((f) => (!q || plain(`${f.city} ${f.country}`).includes(q) || plain(f.code).startsWith(q))
      && (!x.country || f.country === x.country)
      && (x.maxPrice == null || f.price <= x.maxPrice)
      && (!x.dealsOnly || isDeal(f, minPctBelow))
      && (!x.directOnly || f.stops === 0))
    .sort((a, b) => (x.sort === 'discount' ? b.pctBelow - a.pctBelow : 0) || a.price - b.price);
}
