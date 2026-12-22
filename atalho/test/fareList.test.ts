import { describe, expect, it } from 'vitest';
import type { FareRow } from '../src/shared/types';
import { filterFares, NO_FILTER } from '../src/web/fares';

const fare = (code: string, city: string, country: string, price: number, pctBelow: number, stops = 1): FareRow => ({
  key: code, code, city, country, from: 'GRU', origins: ['GRU'], departDate: '2027-01-20', returnDate: '2027-01-27', tripType: 'round_trip',
  price, baseline: Math.round(price / (1 - pctBelow)), usualSource: 'provider', pctBelow, stops, durationMin: 600, dealId: null, separateTickets: false,
});
const fares = [fare('CDG', 'Paris', 'France', 5200, 0.3), fare('LIS', 'Lisbon', 'Portugal', 3000, 0.1, 0), fare('ZRH', 'Zürich', 'Switzerland', 4100, -0.05)];
const codes = (x: Partial<typeof NO_FILTER>) => filterFares(fares, { ...NO_FILTER, ...x }, 0.2).map((f) => f.code);

describe('fares list filters', () => {
  it('orders by lowest price by default, or by biggest discount', () => {
    expect(codes({})).toEqual(['LIS', 'ZRH', 'CDG']);
    expect(codes({ sort: 'discount' })).toEqual(['CDG', 'LIS', 'ZRH']);
  });

  it('filters by text, country, price, deals and direct flights', () => {
    expect(codes({ search: 'zurich' })).toEqual(['ZRH']);
    expect(codes({ search: 'portu' })).toEqual(['LIS']);
    expect(codes({ search: 'cd' })).toEqual(['CDG']);
    expect(codes({ country: 'France' })).toEqual(['CDG']);
    expect(codes({ maxPrice: 4100 })).toEqual(['LIS', 'ZRH']);
    expect(codes({ dealsOnly: true })).toEqual(['CDG']);
    expect(codes({ directOnly: true })).toEqual(['LIS']);
  });
});
