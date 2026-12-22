// Where to buy a deal's tickets. For each ticket of a strategy: find the same
// flights again (cached when recent), on a round trip pick the return flight,
// then ask who sells that itinerary and at what price. Run on request only:
// a ticket costs up to three searches (two one-way).

import { bookingsOf } from '../shared/bookings';
import type { BookingResponse, LegOut, TicketBooking } from '../shared/types';
import { dayShift } from './costing/compare';
import type { Discovery } from './discovery';
import type { CallMeta } from './providers/hub';
import type { FlightOption, FlightsQuery } from './providers/types';

const running = new Map<string, Promise<BookingResponse | null>>();

export function bookingOptions(d: Discovery, dealId: string, kind: string): Promise<BookingResponse | null> {
  const key = `${dealId}|${kind}`;
  const busy = running.get(key);
  if (busy) return busy;
  const p = run(d, dealId, kind).finally(() => running.delete(key));
  running.set(key, p);
  return p;
}

async function run(d: Discovery, dealId: string, kind: string): Promise<BookingResponse | null> {
  const deal = d.store.deal(dealId);
  const s = deal?.comparison.strategies.find((x) => x.kind === kind);
  if (!deal || !s) return null;
  if (deal.status !== 'live') return { state: 'unavailable', message: 'This deal has expired, so there is nothing to book.' };
  const c = d.store.candidate(deal.candidateId)!;
  const prefs = d.prefs();
  let credits = 0;
  const tickets: TicketBooking[] = [];
  for (const b of bookingsOf(s, deal.comparison)) {
    const out: TicketBooking = { ...b, returnLegs: [], offers: [], message: null };
    tickets.push(out);
    const meta: CallMeta = { stage: 'stage3', origins: [b.from], region: c.region, dest: b.to, windowMonths: c.windowMonths, candidateId: c.id, account: c.bucket };
    const q: FlightsQuery = {
      kind: b.returnDate ? 'round_trip' : 'one_way', legs: [{ from: [b.from], to: [b.to], date: b.departDate }],
      returnDate: b.returnDate ?? undefined, bags: prefs.checkedBags, adults: prefs.passengers, currency: d.cfg.currency,
    };
    const step = async (query: FlightsQuery) => {
      const r = await d.hub.flights(query, meta);
      credits += r.credits;
      if (r.skipped === 'budget') out.message = "This month's search budget is used up. Try Google Flights instead.";
      else if (r.status === 'error') out.message = 'Our flight source is not answering right now. Try again shortly.';
      return r.items[0];
    };

    const outbound = (await step(q))?.options ?? [];
    if (!outbound.length) { out.message ??= 'These flights are no longer on sale.'; continue; }
    const want = s.legs.filter((l) => l.ticket === b.ticket).map((l) => l.flightNumber).join();
    const pick = outbound.find((o) => o.segments.map((x) => x.flightNumber).join() === want) ?? cheapest(outbound);
    let token = pick.bookingToken;
    if (b.returnDate) {
      if (!pick.departureToken) { out.message = "We couldn't get the return flights for this ticket."; continue; }
      const back = (await step({ ...q, departureToken: pick.departureToken }))?.options ?? [];
      if (!back.length) { out.message ??= 'No return flights are on sale for this date any more.'; continue; }
      const ret = cheapest(back);
      out.returnLegs = ret.segments.map((x) => ({
        from: x.from, to: x.to, departTime: x.depart.slice(11, 16), arriveTime: x.arrive.slice(11, 16) + dayShift(x.depart, x.arrive),
        carrier: x.carrierName || x.carrier, flightNumber: x.flightNumber, durationMin: x.durationMin, ticket: b.ticket, provider: '', source: 'google_flights',
      } satisfies LegOut));
      token = ret.bookingToken;
    }
    if (!token) { out.message = "We couldn't get booking options for this ticket."; continue; }
    out.offers = ((await step({ ...q, bookingToken: token }))?.offers ?? []).sort((x, y) => x.price - y.price);
    if (!out.offers.length) out.message ??= 'No seller is offering this itinerary right now.';
  }
  return { state: 'ok', tickets, credits };
}

const cheapest = (o: FlightOption[]) => o.reduce((a, b) => (b.price < a.price ? b : a));
