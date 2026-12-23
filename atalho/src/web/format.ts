import { locale, t } from './i18n';

// Non-breaking space: a price never splits across lines.
export const brl = (n: number) => 'R$\u00a0' + Math.round(n).toLocaleString('pt-BR');
export const num = (n: number) => Math.round(n).toLocaleString('pt-BR');
export const dur = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;
export function ago(iso: string | null): string {
  if (!iso) return t('not yet');
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4));
  if (m < 60) return t('{n} min ago', { n: m });
  const h = Math.round(m / 60);
  return h < 48 ? t('{n} h ago', { n: h }) : t('{n} days ago', { n: Math.round(h / 24) });
}
export const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '—');
export const longDate = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Google Flights search for the same trip type and dates we priced (round trip when there's a return date). */
export function flightsLink(b: { from: string; to: string; departDate: string; returnDate?: string | null }) {
  const q = b.returnDate
    ? `Flights from ${b.from} to ${b.to} on ${b.departDate} through ${b.returnDate}`
    : `Flights from ${b.from} to ${b.to} on ${b.departDate} one way`;
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}`;
}
