import { describe, expect, it } from 'vitest';
import { bookingOptions } from '../src/server/booking';
import { MockProvider } from '../src/server/providers/mock';
import { parseBookingOptions, SerpApiProvider } from '../src/server/providers/serpapi';
import type { HttpGet } from '../src/server/providers/types';
import { flightsLink } from '../src/web/format';
import { makeDiscovery, testConfig } from './helpers';

async function liveDeal() {
  const t = makeDiscovery();
  await t.d.runCycle();
  const deal = t.store.deals('live')[0];
  expect(deal).toBeTruthy();
  return { ...t, deal };
}

describe('round-trip deals', () => {
  it('give every ticket its own travel dates', async () => {
    const { deal } = await liveDeal();
    const comp = deal.comparison;
    expect(comp.returnDate).toBeTruthy();
    for (const s of comp.strategies) {
      expect(s.bookings).toHaveLength(s.tickets);
      for (const b of s.bookings!) {
        expect(b.returnDate, `${s.kind} ticket ${b.ticket}`).toBeTruthy();
        expect(b.returnDate! > b.departDate).toBe(true);
      }
    }
    const a = comp.strategies.find((s) => s.kind === 'conventional')!;
    expect(a.bookings![0]).toMatchObject({ departDate: comp.departDate, returnDate: comp.returnDate });
  });

  it('link to a Google Flights round-trip search, not one-way', () => {
    const rt = decodeURIComponent(flightsLink({ from: 'REC', to: 'LIS', departDate: '2027-10-15', returnDate: '2027-10-29' }));
    expect(rt).toContain('REC to LIS on 2027-10-15 through 2027-10-29');
    expect(rt).not.toContain('one way');
    expect(decodeURIComponent(flightsLink({ from: 'REC', to: 'LIS', departDate: '2027-10-15' }))).toContain('one way');
  });
});

describe('where to book', () => {
  it('finds the return flight and the sellers for each ticket, then answers from cache', async () => {
    const { d, deal } = await liveDeal();
    const a = deal.comparison.strategies.find((s) => s.kind === 'conventional')!;
    const r = await bookingOptions(d, deal.id, 'conventional');
    expect(r?.state).toBe('ok');
    if (r?.state !== 'ok') return;
    expect(r.credits).toBe(3); // flights, return flights, booking options
    expect(r.tickets).toHaveLength(1);
    const t = r.tickets[0];
    expect(t.message).toBeNull();
    expect(t.returnLegs.length).toBeGreaterThan(0);
    expect(t.returnLegs[0].from).toBe(a.legs[a.legs.length - 1].to);
    expect(t.returnLegs[t.returnLegs.length - 1].to).toBe(a.legs[0].from);
    expect(t.offers.length).toBeGreaterThan(1);
    expect(t.offers.map((o) => o.price)).toEqual([...t.offers.map((o) => o.price)].sort((x, y) => x - y));
    expect(t.offers[0].request?.url).toMatch(/^https:\/\//);

    const again = await bookingOptions(d, deal.id, 'conventional');
    expect(again).toEqual({ ...r, credits: 0 });
  });

  it('covers every ticket of a separate-ticket strategy', async () => {
    const { d, store } = await liveDeal();
    const deal = store.deals('live').find((x) => x.comparison.strategies.some((s) => s.tickets > 1));
    if (!deal) return;
    const s = deal.comparison.strategies.find((x) => x.tickets > 1)!;
    const r = await bookingOptions(d, deal.id, s.kind);
    if (r?.state !== 'ok') throw new Error('expected offers');
    expect(r.tickets.map((t) => t.ticket)).toEqual(s.bookings!.map((b) => b.ticket));
    for (const t of r.tickets) expect(t.offers.length, `ticket ${t.ticket}: ${t.message}`).toBeGreaterThan(0);
  });

  it('returns null for an unknown deal or strategy', async () => {
    const { d, deal } = await liveDeal();
    expect(await bookingOptions(d, 'ffff', 'conventional')).toBeNull();
    expect(await bookingOptions(d, deal.id, 'nonsense')).toBeNull();
  });
});

describe('SerpApi booking options', () => {
  const raw = [
    { separate_tickets: false, together: { book_with: 'TAP Air Portugal', airline: true, price: 3172, option_title: 'Classic', marketed_as: ['TP 12'], booking_request: { url: 'https://www.google.com/travel/clk/f', post_data: 'u=abc&x=1' } } },
    { separate_tickets: true, departing: { book_with: 'Agency', price: 1500, booking_request: { url: 'https://agency.example/', post_data: null } }, returning: { book_with: 'Agency', price: 1600, booking_request: { url: 'javascript:alert(1)' } } },
    { separate_tickets: false, together: { book_with: 'No price' } },
  ];
  it('parses sellers, prices and https booking requests only', () => {
    const { offers, dropped } = parseBookingOptions(raw);
    expect(dropped).toBe(1);
    expect(offers).toEqual([
      { seller: 'TAP Air Portugal', airline: true, price: 3172, title: 'Classic', flights: ['TP 12'], request: { url: 'https://www.google.com/travel/clk/f', postData: 'u=abc&x=1' }, part: 'together' },
      { seller: 'Agency', airline: false, price: 1500, title: null, flights: [], request: { url: 'https://agency.example/', postData: null }, part: 'departing' },
      { seller: 'Agency', airline: false, price: 1600, title: null, flights: [], request: null, part: 'returning' },
    ]);
  });

  it('sends departure_token for return flights and booking_token for sellers', async () => {
    const urls: string[] = [];
    const http = (async (url: string) => { urls.push(url); return { status: 200, json: async () => ({ best_flights: [], booking_options: raw }) }; }) as unknown as HttpGet;
    const cfg = testConfig();
    const p = new SerpApiProvider({ apiKey: 'k', gl: 'br', hl: 'en', timeoutMs: 1000, creditsPerSearch: cfg.budget.creditsPerSearch, http });
    const base = { kind: 'round_trip' as const, legs: [{ from: ['REC'], to: ['LIS'], date: '2027-10-15' }], returnDate: '2027-10-29', bags: 1, adults: 1, currency: 'BRL' };
    await p.flights({ ...base, departureToken: 'DEP' });
    const r = await p.flights({ ...base, bookingToken: 'BOOK' });
    expect(new URL(urls[0]).searchParams.get('departure_token')).toBe('DEP');
    expect(new URL(urls[1]).searchParams.get('booking_token')).toBe('BOOK');
    expect(new URL(urls[1]).searchParams.get('departure_token')).toBeNull();
    expect(r.items[0].offers).toHaveLength(3);
  });
});

describe('demo data', () => {
  it('is removed, with its credits, when live data takes over', async () => {
    const { store, d } = await liveDeal();
    expect(store.deals('live').length).toBeGreaterThan(0);
    const gone = store.purgeMockData();
    expect(gone.deals).toBeGreaterThan(0);
    expect(gone.searches).toBeGreaterThan(0);
    expect(store.deals('live')).toHaveLength(0);
    expect(store.observationsSince('2000-01-01')).toHaveLength(0);
    expect(store.searches('2000-01-01')).toHaveLength(0);
    expect(Object.values(d.budget.spent(d.clock())).every((v) => v === 0)).toBe(true);
    expect(store.purgeMockData()).toEqual({ deals: 0, candidates: 0, observations: 0, searches: 0 });
  });

  it('leaves the mock provider ids recognisable', () => {
    expect(new MockProvider().id.startsWith('mock')).toBe(true);
    expect(new MockProvider({ id: 'mock-b' }).id.startsWith('mock')).toBe(true);
  });
});
