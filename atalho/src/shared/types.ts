// Types shared by the discovery engine (server) and the UI (web).

export type RegionId =
  | 'europe'
  | 'north_america'
  | 'south_america'
  | 'asia'
  | 'africa'
  | 'oceania'
  | 'brazil_domestic';

export type BucketId = 'br_europe' | 'br_domestic' | 'other_intl';
/** Ledger accounts: the three discovery buckets plus the capped gap-recovery pool. */
export type LedgerAccount = BucketId | 'recovery';

export type WindowMonths = 1 | 3 | 6 | 9 | 12;
export type TripType = 'one_way' | 'round_trip' | 'multi_city' | 'open_jaw';

/**
 * Outcome of one provider call. `empty` means the provider returned nothing,
 * NOT that no flights exist. There is deliberately no "no flights" status.
 */
export type ResultStatus = 'ok' | 'partial' | 'empty' | 'error';

export type Engine = 'explore' | 'deals' | 'flights';
export type Stage = 'stage1' | 'stage3' | 'recovery' | 'compare';

export type StrategyKind = 'conventional' | 'gateway_onward' | 'positioning' | 'positioning_gateway';
export type RiskLevel = 'Low' | 'Medium' | 'High';

export type DealTag = 'Direct' | 'Self-transfer' | "You didn't search this" | 'Unexpected gateway';

export interface DealCard {
  id: string;
  city: string;
  country: string;
  code: string;
  region: RegionId;
  from: string;
  route: string;
  stops: string;
  price: number;
  typical: number;
  baselineSource: BaselineSource;
  dates: string;
  departDate: string;
  returnDate?: string;
  windowMonths: WindowMonths;
  tripType: TripType;
  durationMin?: number;
  tags: DealTag[];
  selfTransfer: boolean;
  exceptional: boolean;
  hasComparison: boolean;
  provider: string;
  checkedAt: string;
}

export type BaselineSource = 'route_history' | 'regional_median' | 'provider_typical' | 'seed';

export interface GatewayEntry {
  code: string;
  city: string;
  /** Departure airport, or null when the fare came from a search of several and the source didn't say which. */
  from: string | null;
  /** The airports that search covered. */
  origins: string[];
  price: number;
  baseline: number;
  pctBelow: number;
  deltaVsLastWeek: number | null;
  monitored: 'seed' | 'promoted' | 'unmonitored';
  departDate: string;
  returnDate: string | null;
  tripType: TripType;
  /** From a cache of other people's searches (Aviasales): to be confirmed. */
  cached: boolean;
  link: string | null;
  /** A live, fully checked deal to this airport, if there is one, and its total price. */
  dealId: string | null;
  dealPrice: number | null;
  /** Which trip that checked deal is: not always the one this entry shows. */
  dealTrip?: { from: string | null; departDate: string; returnDate: string | null };
}

/** One line of the fares list: a fare seen in discovery, or a trip that has been fully checked. */
export interface FareRow {
  key: string;
  code: string;
  city: string;
  country: string;
  /** null when the source didn't say which of `origins` the fare leaves from. */
  from: string | null;
  origins: string[];
  departDate: string;
  returnDate: string | null;
  tripType: TripType;
  price: number;
  /** What it usually costs, and where that figure comes from. */
  baseline: number;
  usualSource: 'history' | 'provider' | 'region';
  pctBelow: number;
  stops: number | null;
  durationMin: number | null;
  /** Set for a checked trip; `price` is then its total, transfers included, without bags. */
  dealId: string | null;
  separateTickets: boolean;
  /** When the fare was seen, or the trip checked. */
  seenAt: string;
  /** From a cache of other people's searches (Aviasales): a lead to confirm, not a current price. */
  cached: boolean;
  /** The source's own page for the fare. */
  link: string | null;
}

export interface CompareSeller {
  name: string;
  price: number;
  link: string;
  airline: boolean;
}

/** Skyscanner's answer for one exact round trip. */
export type CompareResponse =
  | { state: 'ok'; price: number; airlines: string[]; stops: number | null; sellers: CompareSeller[]; fetchedAt: string }
  | { state: 'unavailable'; message: string };

export interface FeedResponse {
  region: RegionId;
  /** Every fare and checked trip matching the filters, cheapest first. */
  fares: FareRow[];
  gateways: GatewayEntry[];
  updatedAt: string | null;
  /** Coverage of the scope the user is looking at. Never "no flights". */
  coverage: { status: ResultStatus | 'unknown'; lastChecked: string | null; provider: string | null; alternativeProviders: number };
}

export interface CostLine {
  kind: 'fare' | 'baggage' | 'transfer' | 'overnight' | 'risk';
  label: string;
  note: string;
  amount: number;
  /** false for allowances that are not paid at booking (risk). */
  cash: boolean;
}

export interface LegOut {
  from: string;
  to: string;
  departTime: string;
  arriveTime: string;
  carrier: string;
  flightNumber: string;
  durationMin: number;
  ticket: number;
  provider: string;
  source: string;
}

export interface ConnectionOut {
  at: string;
  minutes: number;
  protected: boolean;
  selfTransfer: boolean;
  overnight: boolean;
  airportChange: string | null;
  terminalChange: string | null;
  schengenEntry: boolean;
  minSafeMinutes: number;
  note: string;
}

export interface SelfTransferRisk {
  key: 'no_protection' | 'recheck_bags' | 'airport_change' | 'terminal_change' | 'min_connection' | 'schengen_entry';
  title: string;
  detail: string;
}

/** One ticket to buy: its route and travel dates (a return date when it's a round-trip ticket). */
export interface BookingOut {
  ticket: number;
  from: string;
  to: string;
  departDate: string;
  returnDate: string | null;
}

/** One way to buy a ticket: a seller (airline or agency) and its price. */
export interface BookingOffer {
  seller: string;
  airline: boolean;
  /** Fare for all passengers, before any bag fees. */
  price: number;
  title: string | null;
  flights: string[];
  /** The seller's page with this itinerary filled in: POST postData to url when it's set, otherwise open url. */
  request: { url: string; postData: string | null } | null;
  /** together: the whole ticket. departing/returning: the seller sells each direction separately. */
  part: 'together' | 'departing' | 'returning';
}

export interface TicketBooking {
  ticket: number;
  from: string;
  to: string;
  departDate: string;
  returnDate: string | null;
  /** The return flight the offers are for (round trips). */
  returnLegs: LegOut[];
  offers: BookingOffer[];
  /** Why there are no offers, when there are none. */
  message: string | null;
}

export type BookingResponse =
  | { state: 'ok'; tickets: TicketBooking[]; credits: number }
  | { state: 'unavailable'; message: string };

export interface StrategyResult {
  kind: StrategyKind;
  letter: 'A' | 'B' | 'C' | 'B+C';
  title: string;
  path: string;
  tickets: number;
  separateTickets: boolean;
  /** Outbound legs. On a round trip the return flight is picked when booking. */
  legs: LegOut[];
  connections: ConnectionOut[];
  /** Missing on deals saved before tickets carried dates. */
  bookings?: BookingOut[];
  costs: CostLine[];
  /** Cash cost: everything you pay. Excludes the risk allowance. */
  total: number;
  /** total + risk allowance + value of time. Used for ranking. */
  effectiveTotal: number;
  doorToDoorMin: number;
  risk: RiskLevel;
  risks: SelfTransferRisk[];
  savingsVsConventional: number;
  savingsPct: number;
  best: boolean;
}

export interface ComparisonOut {
  dealId: string;
  destination: { code: string; city: string; country: string };
  departDate: string;
  returnDate?: string;
  passengers: number;
  checkedBags: number;
  checkedAt: string;
  strategies: StrategyResult[];
  recommendation: string | null;
}

export interface PerfRow {
  name: string;
  searches: number;
  credits: number;
  results: number;
  empty: number;
  errors: number;
  partial: number;
  promoted: number;
  deals: number;
  dealsPer1k: number;
}

export interface BudgetBucketOut {
  bucket: LedgerAccount;
  name: string;
  share: number;
  allocated: number;
  spent: number;
}

export interface GapOut {
  key: string;
  airport: string;
  region: RegionId;
  provider: string;
  /** Travel windows affected, e.g. [6, 9, 12]. */
  windows: WindowMonths[];
  streak: number;
  runs: number;
  lastOk: string | null;
  status: 'open' | 'recovering' | 'paused' | 'resolved';
  evidence: string;
  action: string;
}

export interface HealthResponse {
  period: string;
  dayOfPeriod: number;
  daysInPeriod: number;
  totalCredits: number;
  spent: number;
  projectedRunOut: string | null;
  buckets: BudgetBucketOut[];
  perf: Record<'airport' | 'region' | 'provider' | 'window', PerfRow[]>;
  gaps: GapOut[];
  reallocations: { at: string; bucket: string; from: number; to: number; reason: string }[];
  /** Daily lowest prices kept per route: first day, days covered and rows. */
  history: { since: string | null; days: number; prices: number };
  /** Past prices that came with route searches, for those exact trips. */
  routeHistory: { trips: number; prices: number; since: string | null };
}

export interface UserPrefs {
  homeAirports: string[];
  anyBrazilianAirport: boolean;
  /** Regions/countries/airports the user cares about. Boosts budget and ranking; never filters discovery. */
  preferredRegions: RegionId[];
  preferredCountries: string[];
  preferredDestinations: string[];
  windowMonths: WindowMonths;
  tripType: TripType;
  includeSeparateTickets: boolean;
  passengers: number;
  checkedBags: number;
  /** BRL per hour of door-to-door time. */
  valueOfTimePerHour: number;
  riskTolerance: 'low' | 'medium' | 'high';
  maxPrice: number | null;
}
