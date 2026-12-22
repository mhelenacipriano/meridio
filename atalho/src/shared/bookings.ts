import type { BookingOut, StrategyResult } from './types';

/** The tickets to buy; rebuilt from the legs for deals saved before tickets carried dates. */
export function bookingsOf(s: StrategyResult, comp: { departDate: string; returnDate?: string }): BookingOut[] {
  if (s.bookings?.length) return s.bookings;
  const n = Math.max(...s.legs.map((l) => l.ticket));
  return Array.from({ length: n }, (_, i) => {
    const legs = s.legs.filter((l) => l.ticket === i + 1);
    return { ticket: i + 1, from: legs[0].from, to: legs[legs.length - 1].to, departDate: comp.departDate, returnDate: comp.returnDate ?? null };
  });
}

/** Searches a "where to book" lookup can use: per ticket, the flights, the return flights on a round trip, and the sellers. */
export const bookingSearchCount = (s: StrategyResult, roundTrip: boolean) => s.tickets * (roundTrip ? 3 : 2);
