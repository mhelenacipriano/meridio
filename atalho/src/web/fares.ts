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

export const isDeal = (f: FareRow, minPctBelow: number) => f.pctBelow >= minPctBelow;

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
