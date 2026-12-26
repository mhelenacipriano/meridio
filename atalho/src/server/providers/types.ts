// Common interface every flight-data provider implements, so providers can
// be swapped, added, or used as fallbacks for one another.

import type { BookingOffer, Engine, ResultStatus } from '../../shared/types';

export interface ExploreQuery {
  /** One or more departure airports (sent comma-separated where supported). */
  origins: string[];
  /** Region/country kgmid (e.g. /m/02j9z for Europe). */
  arrivalArea?: string;
  /** Single destination airport or kgmid. */
  arrival?: string;
  /** 0 = any month in the next six; 1–12 = that calendar month. */
  month: number;
  tripType: 'round_trip' | 'one_way';
  /** 1 weekend, 2 one week, 3 two weeks. */
  travelDuration: number;
  currency: string;
}

export interface DealsQuery {
  origin: string;
  tripType: 'round_trip' | 'one_way';
  /** Optional outbound window "YYYY-MM-DD,YYYY-MM-DD". */
  outboundRange?: [string, string];
  currency: string;
}

export interface FlightsLegQuery {
  from: string[];
  to: string[];
  date: string;
}

export interface FlightsQuery {
  kind: 'one_way' | 'round_trip' | 'multi_city';
  /** For one_way/round_trip: one element. For multi_city (incl. open-jaw): 2–6. */
  legs: FlightsLegQuery[];
  returnDate?: string;
  bags: number;
  adults: number;
  currency: string;
  /** Round trip: list the return flights that go with this outbound (from FlightOption.departureToken). */
  departureToken?: string;
  /** List who sells this itinerary and at what price (from FlightOption.bookingToken). */
  bookingToken?: string;
}

/** A fare seen in broad discovery (explore or deals). */
export interface FareObservation {
  origin: string | null; // null when the provider doesn't say which of several origins
  origins: string[]; // the origins searched
  dest: string;
  destName: string;
  country: string | null; // ISO code when known
  countryName: string | null;
  departDate: string;
  returnDate: string | null;
  price: number;
  /** Provider-supplied typical/average price for the route, when given. */
  typical: number | null;
  stops: number | null;
  durationMin: number | null;
  airline: string | null;
  /** The source's own page for this fare, when it gives one. */
  link?: string | null;
}

export interface Segment {
  from: string;
  to: string;
  fromName: string;
  toName: string;
  depart: string; // "YYYY-MM-DD HH:mm" local
  arrive: string;
  carrier: string; // IATA code
  carrierName: string;
  flightNumber: string;
  durationMin: number;
}

export interface FlightOption {
  segments: Segment[];
  price: number;
  totalDurationMin: number;
  /** Provider-level layover info; protected because it's one ticket. */
  layovers: { airport: string; minutes: number; overnight: boolean }[];
  /** Set on one-way options and on return options: fetch booking offers with it. */
  bookingToken: string | null;
  /** Set on round-trip outbound options: fetch the return flights with it. */
  departureToken?: string | null;
}

export interface PriceInsights {
  lowest: number | null;
  /** The provider's own verdict: "low", "typical" or "high". */
  level: string | null;
  /** [day, price], one per day. */
  history: [string, number][];
}

export interface FlightsResult {
  options: FlightOption[];
  /** price_insights.typical_price_range when the provider gives it. */
  typicalRange: [number, number] | null;
  /** The rest of price_insights: how this exact trip's lowest price has moved. */
  insights?: PriceInsights;
  /** Answer to a bookingToken query. */
  offers?: BookingOffer[];
}

export interface ProviderResponse<T> {
  status: ResultStatus;
  items: T[];
  credits: number;
  /** Set for status error/empty/partial: why. */
  message?: string;
  /** Items discarded during normalization (e.g. missing price). */
  dropped: number;
  /** True when served from the provider's or our own cache (no credits spent). */
  cached: boolean;
}

export interface FlightProvider {
  readonly id: string;
  readonly engines: ReadonlySet<Engine>;
  /** Costs no search credits; used only when asked for by name, never as a fallback. */
  readonly free?: boolean;
  explore?(q: ExploreQuery): Promise<ProviderResponse<FareObservation>>;
  deals?(q: DealsQuery): Promise<ProviderResponse<FareObservation>>;
  flights?(q: FlightsQuery): Promise<ProviderResponse<FlightsResult>>;
}

/** Fetch-like function, injectable for tests. */
export type HttpGet = (url: string, timeoutMs: number, headers?: Record<string, string>) => Promise<{ status: number; json: () => Promise<unknown> }>;

export const defaultHttpGet: HttpGet = async (url, timeoutMs, headers) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers });
  return { status: res.status, json: () => res.json() };
};

/**
 * Classify a finished call. The rules every adapter shares:
 *  - transport/HTTP/parse failures are `error`;
 *  - zero usable items is `empty` (a coverage signal, never "no flights");
 *  - some items dropped during normalization is `partial`.
 */
export function classify(itemCount: number, dropped: number): ResultStatus {
  if (itemCount === 0) return 'empty';
  return dropped > 0 ? 'partial' : 'ok';
}
