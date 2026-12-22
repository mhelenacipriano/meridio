import { describe, expect, it } from 'vitest';
import type { FareRow } from '../src/shared/types';
import { byDestination, filterFares, flightOrigins, NO_FILTER, usualOf, versusUsual } from '../src/web/fares';

const fare = (code: string, city: string, country: string, price: number, pctBelow: number, stops = 1): FareRow => ({
  key: code, code, city, country, from: 'GRU', origins: ['GRU'], departDate: '2027-01-20', returnDate: '2027-01-27', tripType: 'round_trip',
  price, baseline: Math.round(price / (1 - pctBelow)), usualSource: 'provider', pctBelow, stops, durationMin: 600, dealId: null, separateTickets: false, seenAt: '2026-12-11T12:00:00.000Z', cached: false, link: null,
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

describe('one row per destination', () => {
  it('groups fares, keeping the chosen order between and inside groups', () => {
    const list = [fare('LIS', 'Lisbon', 'Portugal', 3000, 0.1), fare('CDG', 'Paris', 'France', 3100, 0.3), { ...fare('LIS', 'Lisbon', 'Portugal', 3200, 0.05), key: 'LIS2' }];
    expect(byDestination(filterFares(list, NO_FILTER, 0.2)).map((g) => [g.code, g.fares.map((f) => f.price)])).toEqual([['LIS', [3000, 3200]], ['CDG', [3100]]]);
    expect(byDestination(filterFares(list, { ...NO_FILTER, sort: 'discount' }, 0.2)).map((g) => g.code)).toEqual(['CDG', 'LIS']);
  });

  it('offers a Google Flights search only from airports that can apply', () => {
    expect(flightOrigins({ from: 'GRU', origins: ['GRU', 'REC'] }, ['REC'])).toEqual(['GRU']);
    expect(flightOrigins({ from: null, origins: ['GIG', 'REC', 'BEL'] }, ['REC', 'GIG'])).toEqual(['GIG', 'REC']);
    expect(flightOrigins({ from: null, origins: ['GIG', 'REC'] }, 'any')).toEqual(['GIG', 'REC']);
  });
});

describe('cached leads', () => {
  it('are never counted as deals', () => {
    const lead = { ...fare('LIS', 'Lisbon', 'Portugal', 2000, 0.5), cached: true };
    expect(filterFares([lead], { ...NO_FILTER, dealsOnly: true }, 0.2)).toEqual([]);
  });
});

describe('a fare against its usual price', () => {
  it('crosses out only the route\u2019s own usual price, and only when the fare beats it', () => {
    expect(versusUsual(1650, 3360, 'own')).toEqual({ direction: 'under', amount: 1710, crossOut: true });
    expect(versusUsual(1650, 3360, 'average').crossOut).toBe(false);
    expect(versusUsual(4100, 2970, 'own')).toEqual({ direction: 'over', amount: 1130, crossOut: false });
    expect(versusUsual(3000, 3005, 'own')).toMatchObject({ direction: 'same', crossOut: false });
  });

  it('treats regional and seeded figures as averages', () => {
    expect([usualOf('history'), usualOf('provider'), usualOf('route_history'), usualOf('provider_typical')]).toEqual(['own', 'own', 'own', 'own']);
    expect([usualOf('region'), usualOf('regional_median'), usualOf('seed')]).toEqual(['average', 'average', 'average']);
  });
});
