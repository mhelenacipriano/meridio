// Date formatting shared by the server read models and the web app.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "1–11 Mar 2027", "28 Feb–5 Mar 2027" or "30 Dec 2026–6 Jan 2027". */
export function dateRange(a: string, b?: string | null): string {
  const d = (s: string) => ({ d: Number(s.slice(8, 10)), m: MONTHS[Number(s.slice(5, 7)) - 1], y: s.slice(0, 4) });
  const x = d(a);
  if (!b) return `${x.d} ${x.m} ${x.y}`;
  const y = d(b);
  if (x.y !== y.y) return `${x.d} ${x.m} ${x.y}–${y.d} ${y.m} ${y.y}`;
  return x.m === y.m ? `${x.d}–${y.d} ${y.m} ${y.y}` : `${x.d} ${x.m}–${y.d} ${y.m} ${y.y}`;
}

/** "YYYY-MM-DD" plus a number of days. */
export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
}

/** A range of trip lengths in nights; either end may be open. */
export interface TripLength { min?: number; max?: number }

/** Whether a round trip is the wanted length. One-way fares have no length, so they always pass. */
export function lasts(t: { departDate: string; returnDate?: string | null }, length: TripLength | undefined): boolean {
  if (!length || !t.returnDate) return true;
  const n = nightsBetween(t.departDate, t.returnDate);
  return n >= (length.min ?? 0) && n <= (length.max ?? Infinity);
}

export const nightsBetween = (depart: string, ret: string) => Math.round((Date.parse(ret) - Date.parse(depart)) / 864e5);
