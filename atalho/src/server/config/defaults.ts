// Every list, threshold and percentage the engine uses lives here.
// Override any part with atalho.config.json (or ATALHO_CONFIG=path) — see load.ts.
// Values marked "verify" come from the spec's seed lists and must be checked
// against current schedules / provider docs before being relied on.

import type { BucketId, RegionId, UserPrefs, WindowMonths } from '../../shared/types';

export interface BrAirport {
  code: string;
  city: string;
  tier: 'hub' | 'regional';
  enabled: boolean;
  /** Set to an ISO date once current international service has been checked. */
  serviceVerifiedOn: string | null;
  internationalRoutes: string[];
  carriers: string[];
  /** Useful as the domestic-positioning destination in strategy C. */
  positioningOrigin: boolean;
}

export interface Gateway {
  code: string;
  city: string;
  country: string;
  schengen: boolean;
}

export interface RegionDef {
  id: RegionId;
  name: string;
  /** Google Knowledge Graph id (Freebase id on Wikidata, property P646). */
  kgmid: string;
  priority: number;
  bucket: BucketId;
  /** ISO country codes, used to place provider results into a region. */
  countries: string[];
}

export interface BucketDef {
  id: BucketId;
  name: string;
  initialShare: number;
  floor: number;
  ceiling: number;
}

export interface CarrierBagPolicy {
  /** Checked-bag fee per bag per leg in BRL; 0 when one bag is included. */
  checkedFee: number;
  /** Cabin-bag (trolley) fee per leg in BRL; 0 when included. */
  cabinFee: number;
  lowCost: boolean;
}

export const defaults = {
  currency: 'BRL',
  locale: { gl: 'br', hl: 'en' },

  // ---------------------------------------------------------------- airports
  brAirports: [
    { code: 'GRU', city: 'São Paulo–Guarulhos', tier: 'hub', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'OPO', 'MAD', 'BCN', 'CDG', 'FCO', 'MXP', 'LHR', 'AMS', 'FRA', 'MUC', 'ZRH', 'IST', 'MIA', 'JFK', 'EZE', 'SCL'], carriers: ['LA', 'G3', 'AD', 'TP', 'IB', 'AF', 'KL', 'LH', 'BA', 'TK', 'AZ'], positioningOrigin: true },
    { code: 'GIG', city: 'Rio–Galeão', tier: 'hub', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'OPO', 'MAD', 'CDG', 'FRA', 'AMS', 'LHR', 'FCO', 'MIA', 'JFK', 'EZE'], carriers: ['LA', 'G3', 'TP', 'AF', 'KL', 'LH', 'BA', 'IB'], positioningOrigin: true },
    { code: 'VCP', city: 'Campinas–Viracopos', tier: 'hub', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'FLL', 'MCO'], carriers: ['AD', 'TP'], positioningOrigin: true },
    { code: 'BSB', city: 'Brasília', tier: 'hub', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'PTY', 'MIA'], carriers: ['TP', 'CM', 'LA', 'G3'], positioningOrigin: true },
    { code: 'CNF', city: 'Belo Horizonte–Confins', tier: 'hub', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'PTY', 'FLL'], carriers: ['TP', 'CM', 'AD'], positioningOrigin: true },
    { code: 'REC', city: 'Recife', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'FLL', 'PTY'], carriers: ['TP', 'AD', 'CM'], positioningOrigin: true },
    { code: 'FOR', city: 'Fortaleza', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'PTY'], carriers: ['TP', 'CM'], positioningOrigin: true },
    { code: 'SSA', city: 'Salvador', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'PTY'], carriers: ['TP', 'CM'], positioningOrigin: false },
    { code: 'NAT', city: 'Natal', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS'], carriers: ['TP'], positioningOrigin: false },
    { code: 'BEL', city: 'Belém', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS'], carriers: ['TP'], positioningOrigin: false },
    { code: 'MAO', city: 'Manaus', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['PTY', 'MIA'], carriers: ['CM', 'AA'], positioningOrigin: false },
    { code: 'POA', city: 'Porto Alegre', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['LIS', 'PTY', 'EZE', 'MVD'], carriers: ['TP', 'CM', 'AR', 'G3'], positioningOrigin: false },
    { code: 'CWB', city: 'Curitiba', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['PTY', 'EZE'], carriers: ['CM', 'AR'], positioningOrigin: false },
    { code: 'FLN', city: 'Florianópolis', tier: 'regional', enabled: true, serviceVerifiedOn: null, internationalRoutes: ['EZE', 'PTY'], carriers: ['AR', 'CM', 'G3'], positioningOrigin: false },
  ] as BrAirport[],

  // ---------------------------------------------------------------- regions
  // kgmids are Wikidata P646 (Freebase) values, checked Dec 2026. Europe's
  // /m/02j9z is also the example in SerpApi's google_travel_explore docs.
  regions: [
    { id: 'europe', name: 'Europe', kgmid: '/m/02j9z', priority: 3, bucket: 'br_europe', countries: ['PT', 'ES', 'FR', 'IT', 'GB', 'IE', 'NL', 'BE', 'LU', 'DE', 'AT', 'CH', 'CZ', 'PL', 'HU', 'SK', 'SI', 'HR', 'GR', 'RO', 'BG', 'DK', 'SE', 'NO', 'FI', 'IS', 'EE', 'LV', 'LT', 'MT', 'CY', 'TR', 'RS', 'BA', 'ME', 'AL', 'MK'] },
    { id: 'north_america', name: 'North America', kgmid: '/m/059g4', priority: 1, bucket: 'other_intl', countries: ['US', 'CA', 'MX', 'PA', 'CR', 'CU', 'DO', 'PR', 'JM', 'BS', 'GT'] },
    { id: 'south_america', name: 'South America', kgmid: '/m/06n3y', priority: 1, bucket: 'other_intl', countries: ['AR', 'UY', 'PY', 'CL', 'PE', 'BO', 'CO', 'EC', 'VE', 'GY', 'SR', 'GF'] },
    { id: 'asia', name: 'Asia', kgmid: '/m/0j0k', priority: 1, bucket: 'other_intl', countries: ['JP', 'CN', 'KR', 'TH', 'VN', 'SG', 'MY', 'ID', 'PH', 'IN', 'AE', 'QA', 'IL', 'JO', 'HK', 'TW'] },
    { id: 'africa', name: 'Africa', kgmid: '/m/0dg3n1', priority: 1, bucket: 'other_intl', countries: ['ZA', 'MA', 'EG', 'AO', 'CV', 'SN', 'KE', 'TZ', 'ET', 'MZ', 'TN', 'NG'] },
    // Wikidata labels Q538 "Insular Oceania"; verify Google resolves it as the continent.
    { id: 'oceania', name: 'Oceania', kgmid: '/m/05nrg', priority: 1, bucket: 'other_intl', countries: ['AU', 'NZ', 'FJ', 'PF', 'NC'] },
    { id: 'brazil_domestic', name: 'Brazil domestic', kgmid: '/m/015fr', priority: 2, bucket: 'br_domestic', countries: ['BR'] },
  ] as RegionDef[],

  /** Sub-regions users may narrow to. A view filter only; discovery is never restricted by them. */
  subRegions: {
    iberia: { name: 'Iberia', kgmid: '/m/03v9w', countries: ['PT', 'ES'] },
    western_europe: { name: 'Western Europe', kgmid: '/m/0852h', countries: ['PT', 'ES', 'FR', 'BE', 'NL', 'LU', 'DE', 'AT', 'CH', 'IE', 'GB'] },
  } as Record<string, { name: string; kgmid: string; countries: string[] }>,

  // ---------------------------------------------------------------- gateways
  gateways: [
    { code: 'LIS', city: 'Lisbon', country: 'PT', schengen: true },
    { code: 'OPO', city: 'Porto', country: 'PT', schengen: true },
    { code: 'MAD', city: 'Madrid', country: 'ES', schengen: true },
    { code: 'BCN', city: 'Barcelona', country: 'ES', schengen: true },
    { code: 'CDG', city: 'Paris', country: 'FR', schengen: true },
    { code: 'ORY', city: 'Paris', country: 'FR', schengen: true },
    { code: 'FCO', city: 'Rome', country: 'IT', schengen: true },
    { code: 'MXP', city: 'Milan', country: 'IT', schengen: true },
    { code: 'LHR', city: 'London', country: 'GB', schengen: false },
    { code: 'LGW', city: 'London', country: 'GB', schengen: false },
    { code: 'AMS', city: 'Amsterdam', country: 'NL', schengen: true },
    { code: 'FRA', city: 'Frankfurt', country: 'DE', schengen: true },
    { code: 'MUC', city: 'Munich', country: 'DE', schengen: true },
    { code: 'BRU', city: 'Brussels', country: 'BE', schengen: true },
    { code: 'ZRH', city: 'Zurich', country: 'CH', schengen: true },
    { code: 'DUB', city: 'Dublin', country: 'IE', schengen: false },
    { code: 'VIE', city: 'Vienna', country: 'AT', schengen: true },
    { code: 'BUD', city: 'Budapest', country: 'HU', schengen: true },
    { code: 'IST', city: 'Istanbul', country: 'TR', schengen: false },
  ] as Gateway[],
  /** Countries outside Schengen (for the "Schengen entry at gateway" warning). */
  nonSchengenCountries: ['GB', 'IE', 'TR', 'RS', 'BA', 'ME', 'AL', 'MK', 'CY'],
  gatewayPromotion: {
    /** An unlisted European airport is promoted after this many cheap sightings… */
    minCheapHits: 3,
    /** …within this many days… */
    lookbackDays: 30,
    /** …where "cheap" means at least this far below its baseline. */
    minPctBelow: 0.2,
  },
  cheapEntry: {
    /** A gateway is an unexpectedly cheap entry when this far below its own baseline… */
    minPctBelowOwnBaseline: 0.2,
    /** …or this far below the regional median for the same origin and window. */
    minPctBelowRegionalMedian: 0.15,
  },

  // ---------------------------------------------------------------- windows
  windows: [1, 3, 6, 9, 12] as WindowMonths[],
  /** Trip shape used for broad discovery. */
  discoveryTripType: 'round_trip' as 'round_trip' | 'one_way',
  /** google_travel_explore travel_duration: 1 weekend, 2 one week, 3 two weeks. */
  exploreTravelDuration: 2,

  // ---------------------------------------------------------------- funnel
  funnel: {
    /** Departure airports combined into one comma-separated explore query. */
    exploreDepartureGroupSize: 4,
    /** Regions where the user's own airports are explored one at a time, so each fare names its airport… */
    ownAirportRegions: ['europe'] as string[],
    /** …for at most this many of them (each is one more search per refresh). */
    maxOwnAirports: 4,
    /** Stage 2: minimum anomaly (share below baseline) to promote to Stage 3. */
    promoteMinPctBelow: 0.2,
    /** Stage 2: at most this many promotions per bucket per cycle. */
    maxPromotionsPerBucket: { br_europe: 6, br_domestic: 2, other_intl: 3 } as Record<BucketId, number>,
    /** Stage 2: drop candidates already promoted within this many hours (dedupe). */
    dedupeHours: 72,
    /** Stage 3: hard cap on credits spent per promoted candidate. */
    maxStage3CreditsPerCandidate: 8,
    /** Stage 3: how many cheap gateways to try as strategy B per candidate. */
    maxGatewaysPerCandidate: 2,
    /** Stage 3: how many positioning airports to try as strategy C per candidate. */
    maxPositioningPerCandidate: 1,
    /** Only try B or C when Stage 1 data suggests at least this saving vs A. */
    minExpectedSavingsPct: 0.08,
    /** Gateway combos: at most this many likely final destinations per cheap gateway per cycle. */
    maxComboTargets: 4,
    /** Gateway combos promoted to Stage 3 per cycle (their own lane, outside the bucket caps). */
    maxComboPromotions: 2,
    /** Onward intra-Europe fare estimate (BRL) used before a real search. */
    onwardEstimate: { round_trip: 900, one_way: 500 },
    /** Estimated domestic positioning fare (BRL) used to decide whether strategy C is worth a search. */
    positioningEstimate: { round_trip: 700, one_way: 400 },
    /** Ranking bonus for destinations the user didn't pick (open-destination discovery). */
    unsolicitedBonus: 0.03,
    /** Ranking bonus multiplier applied by region priority. */
    regionPriorityWeight: 0.02,
  },

  exceptional: {
    /** 'pct' | 'abs' | 'either' | 'both' — how the two tests combine. */
    mode: 'pct' as 'pct' | 'abs' | 'either' | 'both',
    minPctBelowBaseline: 0.3,
    /** Absolute caps in BRL, per region, round trip. */
    maxPrice: { europe: 3000, north_america: 2500, south_america: 800, asia: 4500, africa: 3500, oceania: 5500, brazil_domestic: 350 } as Record<RegionId, number>,
  },

  baselines: {
    lookbackDays: 120,
    /** Observations needed before a route's own history counts as its baseline. */
    minSamples: 5,
    /** Used until history accumulates (BRL, round trip, economy). */
    seed: { europe: 4200, north_america: 3600, south_america: 1300, asia: 6500, africa: 5000, oceania: 7500, brazil_domestic: 750 } as Record<RegionId, number>,
    /** One-way fares are taken as this share of the round-trip seed. */
    oneWayFactor: 0.6,
  },

  // ---------------------------------------------------------------- budget
  budget: {
    monthlyCredits: 120000,
    /** Share of the monthly API budget reserved for discovery (Stage 1 + 3). */
    discoveryShare: 1,
    /** Share of discovery credits set aside for gap recovery. Hard cap. */
    recoveryShare: 0.05,
    buckets: [
      { id: 'br_europe', name: 'Brazil → Europe', initialShare: 0.5, floor: 0.35, ceiling: 0.7 },
      { id: 'br_domestic', name: 'Brazil domestic', initialShare: 0.25, floor: 0.1, ceiling: 0.4 },
      { id: 'other_intl', name: 'Other international', initialShare: 0.25, floor: 0.1, ceiling: 0.4 },
    ] as BucketDef[],
    rebalance: {
      /** Exponent on relative yield (exceptional deals per credit). 0 disables. */
      performanceExponent: 0.5,
      /** Clamp for the performance factor. */
      performanceClamp: [0.6, 1.6] as [number, number],
      /** Credits of prior evidence (at the overall yield) added to each bucket. */
      priorCredits: 2000,
      /** Extra weight for buckets matching the user's preferred regions. */
      preferenceBoost: 0.25,
      /** Maximum share moved per bucket per rebalance. */
      maxStep: 0.05,
      /** Ignore changes smaller than this. */
      minChange: 0.005,
      /** Buckets whose projected burn leaves this much unused by period end release the excess. */
      underspendRelease: 0.5,
    },
    /** Allow spending at most this far ahead of linear pacing. */
    pacingSlack: 0.1,
    cyclesPerDay: 4,
    creditsPerSearch: { explore: 1, deals: 1, flights: 1 } as Record<'explore' | 'deals' | 'flights', number>,
  },

  cache: {
    /** Do not repeat an identical query within this many hours. */
    freshnessHours: { explore: 12, deals: 12, flights: 3 } as Record<'explore' | 'deals' | 'flights', number>,
    /** Stage 1 re-search interval by travel window: far-out fares move slowly. */
    refreshHoursByWindow: { 1: 12, 3: 12, 6: 12, 9: 48, 12: 72 } as Record<WindowMonths, number>,
    /** Multiplier on the interval for regions of priority 1 (Europe has priority 3). */
    lowPriorityRefreshFactor: 2,
  },

  // ---------------------------------------------------------------- coverage
  coverage: {
    /** Consecutive empty/error runs before a combination is a suspected gap. */
    gapMinStreak: 5,
    lookbackDays: 14,
    /** Re-probe a paused gap after this many days. */
    pausedReprobeDays: 7,
    /** Max recovery actions per cycle. */
    maxRecoveryPerCycle: 3,
  },

  // ---------------------------------------------------------------- costing
  costing: {
    baggage: {
      default: { checkedFee: 0, cabinFee: 0, lowCost: false },
      // Low-cost carriers (estimates in BRL per bag per leg; verify).
      FR: { checkedFee: 290, cabinFee: 140, lowCost: true },
      U2: { checkedFee: 260, cabinFee: 120, lowCost: true },
      W6: { checkedFee: 280, cabinFee: 150, lowCost: true },
      VY: { checkedFee: 220, cabinFee: 90, lowCost: true },
      V7: { checkedFee: 200, cabinFee: 90, lowCost: true },
      HV: { checkedFee: 240, cabinFee: 110, lowCost: true },
      PC: { checkedFee: 200, cabinFee: 90, lowCost: true },
      // Brazilian domestic fares are usually sold without a checked bag.
      G3: { checkedFee: 180, cabinFee: 0, lowCost: false },
      AD: { checkedFee: 170, cabinFee: 0, lowCost: false },
      LA: { checkedFee: 180, cabinFee: 0, lowCost: false },
    } as Record<string, CarrierBagPolicy>,
    /** Bag fees apply to domestic legs of these carriers even when international legs include bags. */
    domesticOnlyBagCarriers: ['G3', 'AD', 'LA'],
    /** Ground transfer between airports of the same city: [BRL, minutes]. Keys are sorted "A-B". */
    airportTransfers: {
      'CDG-ORY': [420, 75],
      'LGW-LHR': [330, 90],
      'LHR-STN': [380, 100],
      'LGW-STN': [380, 120],
      'BGY-MXP': [250, 70],
      'LIN-MXP': [220, 60],
      'CIA-FCO': [250, 60],
      'GIG-SDU': [90, 45],
      'CGH-GRU': [140, 60],
      'GRU-VCP': [160, 90],
    } as Record<string, [number, number]>,
    /** Terminal changes by airport, minutes. */
    terminalChangeMinutes: { GRU: 10, LIS: 15, LHR: 30, CDG: 25, MAD: 20, FRA: 15 } as Record<string, number>,
    overnight: {
      /** A separate-ticket connection longer than this needs a hotel. */
      thresholdHours: 8,
      /** Or one that spans this local window. */
      nightStartHour: 0,
      nightEndHour: 5,
      /** …covering at least this much of it. */
      minNightMinutes: 180,
      defaultHotel: 390,
      hotel: { GRU: 390, LIS: 480, MAD: 450, CDG: 650, LHR: 700, FRA: 520 } as Record<string, number>,
    },
    minConnection: {
      /** Minimum safe self-transfer, minutes. */
      selfTransferWithBags: 240,
      selfTransferNoBags: 150,
      /** Extra when the transfer crosses airports. */
      airportChangeExtra: 120,
      /** Domestic arrival → international departure on separate tickets. */
      domesticToInternational: 300,
    },
    risk: {
      /** Probability of missing a self-transfer when the buffer equals the minimum safe connection. */
      missProbAtMin: 0.08,
      /** Probability halves for every this many extra minutes of buffer. */
      halvingMinutes: 90,
      /** Replacement fare when a separate onward ticket is missed, as a multiple of that leg's fare. */
      replacementMultiplier: 1.8,
      replacementFloor: 600,
      /** Risk level thresholds on the risk allowance as a share of total. */
      mediumAt: 0.03,
      highAt: 0.08,
    },
    /** Default value of time (BRL/hour) when the user hasn't set one. */
    valueOfTimePerHour: 25,
    /** Ground time before the first flight and after the last one, minutes. */
    doorBufferMinutes: 150,
  },

  feed: {
    /** Show deals at least this far below typical (total-trip terms). */
    minPctBelow: 0.2,
    /** Hide deals not re-checked within this many hours. */
    maxAgeHours: 72,
  },

  scheduler: {
    intervalMinutes: 360,
  },

  /** Second opinion on one trip (needs OMKAR_API_KEY). */
  skyscanner: {
    /** Omkar Cloud's free plan. */
    monthlyCalls: 1000,
    cacheHours: 6,
  },

  providers: {
    /** Provider ids in preference order per engine. Fallback goes left to right. */
    order: {
      explore: ['serpapi', 'searchapi'],
      deals: ['serpapi', 'searchapi'],
      flights: ['serpapi'],
    } as Record<'explore' | 'deals' | 'flights', string[]>,
    timeoutMs: 30000,
  },

  defaultPrefs: {
    homeAirports: ['GRU', 'GIG', 'FOR', 'REC'],
    anyBrazilianAirport: false,
    preferredRegions: ['europe'],
    preferredCountries: [],
    preferredDestinations: [],
    windowMonths: 6,
    tripType: 'round_trip',
    includeSeparateTickets: true,
    passengers: 1,
    checkedBags: 1,
    valueOfTimePerHour: 25,
    riskTolerance: 'medium',
    maxPrice: null,
  } as UserPrefs,
};

export type Config = typeof defaults;
