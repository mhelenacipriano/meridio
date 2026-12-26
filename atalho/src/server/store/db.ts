// Persistence on Node's built-in SQLite (node:sqlite, Node ≥ 22.13).
// Schema changes go in MIGRATIONS as new entries; never edit an applied one.

import { DatabaseSync } from 'node:sqlite';
import { isCachedSource } from '../../shared/sources';
import type {
  BucketId,
  ComparisonOut,
  Engine,
  LedgerAccount,
  RegionId,
  ResultStatus,
  Stage,
  TripType,
  UserPrefs,
  WindowMonths,
} from '../../shared/types';
import type { FlightsQuery, FlightsResult } from '../providers/types';

/**
 * The part of a fare_history insert that reads a price_observations row, used
 * both by the trigger (p = 'NEW.') and to load what was already stored (p = '').
 * A fare whose airport isn't known has no route, so it is left out.
 */
const historyColumns = (p: string) => {
  const origin = `COALESCE(${p}origin, CASE WHEN instr(${p}origins, ',') = 0 THEN ${p}origins END)`;
  const nights = `CAST(julianday(${p}return_date) - julianday(${p}depart_date) AS INTEGER)`;
  return {
    origin,
    list: `substr(${p}observed_at, 1, 10), ${origin}, ${p}dest, ${p}region, ${p}trip_type, substr(${p}depart_date, 1, 7),
      CASE WHEN ${p}return_date IS NULL THEN '' WHEN ${nights} <= 6 THEN '1-6' WHEN ${nights} <= 10 THEN '7-10' WHEN ${nights} <= 15 THEN '11-15' ELSE '16+' END,
      ${p}provider, ${p}price, ${p}depart_date, ${p}return_date`,
  };
};
const KEEP_LOWEST = `ON CONFLICT DO UPDATE SET price = excluded.price, depart_date = excluded.depart_date, return_date = excluded.return_date
  WHERE excluded.price < fare_history.price`;

const MIGRATIONS: string[] = [
  // 1 — initial schema
  `
  CREATE TABLE price_observations (
    id INTEGER PRIMARY KEY,
    observed_at TEXT NOT NULL,
    origin TEXT,               -- NULL when a multi-origin query didn't say which
    origins TEXT NOT NULL,     -- comma-joined origins searched
    dest TEXT NOT NULL,
    dest_name TEXT NOT NULL,
    country TEXT,
    region TEXT NOT NULL,
    window_months INTEGER NOT NULL,
    trip_type TEXT NOT NULL,
    depart_date TEXT NOT NULL,
    return_date TEXT,
    price REAL NOT NULL,
    typical REAL,
    stops INTEGER,
    duration_min INTEGER,
    provider TEXT NOT NULL,
    engine TEXT NOT NULL
  );
  CREATE INDEX obs_dest ON price_observations(dest, window_months, trip_type, observed_at);
  CREATE INDEX obs_region ON price_observations(region, window_months, trip_type, observed_at);

  CREATE TABLE search_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    period TEXT NOT NULL,
    provider TEXT NOT NULL,
    engine TEXT NOT NULL,
    stage TEXT NOT NULL,
    origins TEXT NOT NULL,
    region TEXT,
    dest TEXT,
    window_months INTEGER,
    cache_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ok','partial','empty','error')),
    results INTEGER NOT NULL,
    dropped INTEGER NOT NULL,
    credits REAL NOT NULL,
    cached INTEGER NOT NULL,
    message TEXT,
    candidate_id TEXT
  );
  CREATE INDEX search_period ON search_log(period);
  CREATE INDEX search_combo ON search_log(region, provider, window_months, at);

  CREATE TABLE credit_ledger (
    search_id INTEGER NOT NULL REFERENCES search_log(id),
    period TEXT NOT NULL,
    account TEXT NOT NULL,
    credits REAL NOT NULL
  );
  CREATE INDEX ledger_period ON credit_ledger(period, account);

  CREATE TABLE query_cache (
    key TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    engine TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    status TEXT NOT NULL,
    payload TEXT NOT NULL
  );

  CREATE TABLE candidates (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    bucket TEXT NOT NULL,
    origin TEXT,
    origins TEXT NOT NULL,
    dest TEXT NOT NULL,
    dest_name TEXT NOT NULL,
    country TEXT,
    region TEXT NOT NULL,
    window_months INTEGER NOT NULL,
    trip_type TEXT NOT NULL,
    depart_date TEXT NOT NULL,
    return_date TEXT,
    price REAL NOT NULL,
    baseline REAL NOT NULL,
    baseline_source TEXT NOT NULL,
    score REAL NOT NULL,
    unsolicited INTEGER NOT NULL,
    unlisted_gateway INTEGER NOT NULL,
    provider TEXT NOT NULL,
    stops INTEGER,
    duration_min INTEGER,
    status TEXT NOT NULL CHECK (status IN ('new','promoted','rejected','detailed','failed')),
    reason TEXT
  );
  CREATE INDEX cand_status ON candidates(status, bucket);
  CREATE INDEX cand_dest ON candidates(dest, window_months, updated_at);

  CREATE TABLE deals (
    id TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL REFERENCES candidates(id),
    created_at TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    exceptional INTEGER NOT NULL,
    best_total REAL NOT NULL,
    conventional_total REAL,
    baseline REAL NOT NULL,
    comparison TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('live','expired'))
  );

  CREATE TABLE gateways (
    code TEXT PRIMARY KEY,
    city TEXT NOT NULL,
    country TEXT,
    source TEXT NOT NULL CHECK (source IN ('seed','promoted')),
    promoted_at TEXT,
    reason TEXT
  );

  CREATE TABLE gaps (
    key TEXT PRIMARY KEY,
    airport TEXT NOT NULL,
    region TEXT NOT NULL,
    provider TEXT NOT NULL,
    window_months INTEGER NOT NULL,
    streak INTEGER NOT NULL,
    runs INTEGER NOT NULL,
    last_ok_at TEXT,
    status TEXT NOT NULL CHECK (status IN ('open','recovering','paused','resolved')),
    evidence TEXT NOT NULL,
    action TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE budget_allocations (
    period TEXT NOT NULL,
    bucket TEXT NOT NULL,
    share REAL NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (period, bucket)
  );

  CREATE TABLE budget_reallocations (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    period TEXT NOT NULL,
    bucket TEXT NOT NULL,
    old_share REAL NOT NULL,
    new_share REAL NOT NULL,
    reason TEXT NOT NULL
  );

  CREATE TABLE user_prefs (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);

  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    deal_id TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 2 — the source's own link for a fare
  `ALTER TABLE price_observations ADD COLUMN link TEXT;`,
  // 3 — price history: the lowest fare seen each day per route, travel month, length of stay and source
  `
  CREATE TABLE fare_history (
    day TEXT NOT NULL,           -- when the price was seen (UTC)
    origin TEXT NOT NULL,
    dest TEXT NOT NULL,
    region TEXT NOT NULL,
    trip_type TEXT NOT NULL,
    travel_month TEXT NOT NULL,  -- YYYY-MM of departure
    stay TEXT NOT NULL,          -- nights: '1-6', '7-10', '11-15', '16+'; '' for one way
    provider TEXT NOT NULL,
    price REAL NOT NULL,
    depart_date TEXT NOT NULL,   -- the trip that had that price
    return_date TEXT,
    PRIMARY KEY (origin, dest, trip_type, travel_month, stay, day, provider)
  ) WITHOUT ROWID;
  CREATE TRIGGER fare_history_record AFTER INSERT ON price_observations WHEN ${historyColumns('NEW.').origin} IS NOT NULL
  BEGIN
    INSERT INTO fare_history VALUES (${historyColumns('NEW.').list}) ${KEEP_LOWEST};
  END;
  INSERT INTO fare_history SELECT ${historyColumns('').list} FROM price_observations WHERE ${historyColumns('').origin} IS NOT NULL ${KEEP_LOWEST};
  `,
  // 4 — what a paid route search says about that exact trip: the provider's usual range and its price on earlier days
  `
  CREATE TABLE route_checks (
    origins TEXT NOT NULL,       -- comma-joined airports searched together
    dest TEXT NOT NULL,
    depart_date TEXT NOT NULL,
    return_date TEXT NOT NULL,   -- '' for one way
    adults INTEGER NOT NULL,
    day TEXT NOT NULL,           -- when it was searched (UTC)
    provider TEXT NOT NULL,
    lowest REAL,
    level TEXT,
    typical_low REAL,
    typical_high REAL,
    PRIMARY KEY (origins, dest, depart_date, return_date, adults, day)
  ) WITHOUT ROWID;
  CREATE TABLE route_price_history (
    origins TEXT NOT NULL,
    dest TEXT NOT NULL,
    depart_date TEXT NOT NULL,
    return_date TEXT NOT NULL,
    adults INTEGER NOT NULL,
    day TEXT NOT NULL,           -- the day that had this price
    price REAL NOT NULL,
    provider TEXT NOT NULL,
    PRIMARY KEY (origins, dest, depart_date, return_date, adults, day)
  ) WITHOUT ROWID;
  `,
];

export interface SearchLogEntry {
  at: string;
  provider: string;
  engine: Engine;
  stage: Stage;
  origins: string[];
  region: RegionId | null;
  dest: string | null;
  windowMonths: WindowMonths | null;
  cacheKey: string;
  status: ResultStatus;
  results: number;
  dropped: number;
  credits: number;
  cached: boolean;
  message?: string;
  candidateId?: string;
  /** How the credits are charged across ledger accounts. Must sum to `credits`. */
  charge: Partial<Record<LedgerAccount, number>>;
}

export interface ObservationRow {
  observedAt: string;
  origin: string | null;
  origins: string[];
  dest: string;
  destName: string;
  country: string | null;
  region: RegionId;
  windowMonths: WindowMonths;
  tripType: TripType;
  departDate: string;
  returnDate: string | null;
  price: number;
  typical: number | null;
  stops: number | null;
  durationMin: number | null;
  provider: string;
  engine: Engine;
  link?: string | null;
}

export interface CandidateRow {
  id: string;
  createdAt: string;
  updatedAt: string;
  bucket: BucketId;
  origin: string | null;
  origins: string[];
  dest: string;
  destName: string;
  country: string | null;
  region: RegionId;
  windowMonths: WindowMonths;
  tripType: TripType;
  departDate: string;
  returnDate: string | null;
  price: number;
  baseline: number;
  baselineSource: string;
  score: number;
  unsolicited: boolean;
  unlistedGateway: boolean;
  provider: string;
  stops: number | null;
  durationMin: number | null;
  status: 'new' | 'promoted' | 'rejected' | 'detailed' | 'failed';
  reason: string | null;
}

export interface DealRow {
  id: string;
  candidateId: string;
  createdAt: string;
  checkedAt: string;
  exceptional: boolean;
  bestTotal: number;
  conventionalTotal: number | null;
  baseline: number;
  comparison: ComparisonOut;
  status: 'live' | 'expired';
}

export interface GapRow {
  key: string;
  airport: string;
  region: RegionId;
  provider: string;
  windowMonths: WindowMonths;
  streak: number;
  runs: number;
  lastOkAt: string | null;
  status: 'open' | 'recovering' | 'paused' | 'resolved';
  evidence: string;
  action: string;
  updatedAt: string;
}

type Row = Record<string, any>;

export const periodOf = (iso: string) => iso.slice(0, 7);

export class Store {
  readonly db: DatabaseSync;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const done = new Set((this.db.prepare('SELECT version FROM schema_migrations').all() as Row[]).map((r) => r.version));
    MIGRATIONS.forEach((sql, i) => {
      const v = i + 1;
      if (done.has(v)) return;
      this.db.exec('BEGIN');
      try {
        this.db.exec(sql);
        this.db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(v, new Date().toISOString());
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    });
  }

  /**
   * Deletes everything the offline mock providers produced: fares, candidates,
   * deals and their alerts, cached answers, gap records, and the searches and
   * credits they were charged. Run when the live providers take over, so demo
   * data never shows as real fares or uses up the month's budget.
   */
  purgeMockData(): { deals: number; candidates: number; observations: number; searches: number } {
    const MOCK = "provider LIKE 'mock%'";
    return this.tx(() => {
      const mockDeals = `SELECT d.id FROM deals d JOIN candidates c ON c.id = d.candidate_id WHERE c.${MOCK}`;
      this.db.prepare(`DELETE FROM notifications WHERE deal_id IN (${mockDeals})`).run();
      const deals = Number(this.db.prepare(`DELETE FROM deals WHERE id IN (${mockDeals})`).run().changes);
      const candidates = Number(this.db.prepare(`DELETE FROM candidates WHERE ${MOCK}`).run().changes);
      const observations = Number(this.db.prepare(`DELETE FROM price_observations WHERE ${MOCK}`).run().changes);
      this.db.prepare(`DELETE FROM credit_ledger WHERE search_id IN (SELECT id FROM search_log WHERE ${MOCK})`).run();
      const searches = Number(this.db.prepare(`DELETE FROM search_log WHERE ${MOCK}`).run().changes);
      this.db.prepare(`DELETE FROM fare_history WHERE ${MOCK}`).run();
      this.db.prepare(`DELETE FROM route_checks WHERE ${MOCK}`).run();
      this.db.prepare(`DELETE FROM route_price_history WHERE ${MOCK}`).run();
      this.db.prepare(`DELETE FROM query_cache WHERE ${MOCK}`).run();
      this.db.prepare(`DELETE FROM gaps WHERE ${MOCK}`).run();
      return { deals, candidates, observations, searches };
    });
  }

  /** What the database holds, for the startup log: searches by engine and result, fares and live deals. */
  summary(sinceIso: string) {
    const searches: Record<string, number> = {};
    for (const r of this.db.prepare('SELECT engine, status, COUNT(*) n FROM search_log WHERE at >= ? GROUP BY engine, status').all(sinceIso) as Row[]) {
      searches[`${r.engine} ${r.status}`] = r.n;
    }
    const count = (sql: string, ...args: string[]) => (this.db.prepare(sql).get(...args) as Row).n as number;
    const group = (sql: string, ...args: string[]) => Object.fromEntries((this.db.prepare(sql).all(...args) as Row[]).map((r) => [r.k, r.n as number]));
    return {
      searches,
      dropped: count('SELECT COALESCE(SUM(dropped), 0) n FROM search_log WHERE at >= ?', sinceIso),
      fares: count('SELECT COUNT(*) n FROM price_observations WHERE observed_at >= ?', sinceIso),
      liveDeals: count("SELECT COUNT(*) n FROM deals WHERE status = 'live'"),
      pausedGaps: count("SELECT COUNT(*) n FROM gaps WHERE status = 'paused'"),
      faresByRegion: group('SELECT region k, COUNT(*) n FROM price_observations WHERE observed_at >= ? GROUP BY region', sinceIso),
      candidates: group('SELECT status k, COUNT(*) n FROM candidates WHERE updated_at >= ? GROUP BY status', sinceIso),
      lastDiscard: (this.db.prepare('SELECT message FROM search_log WHERE at >= ? AND dropped > 0 AND message IS NOT NULL ORDER BY id DESC LIMIT 1').get(sinceIso) as Row | undefined)?.message ?? null,
    };
  }

  /**
   * Run at startup, which usually follows a fix to the code or the key: drops
   * failed searches (never billed) and all gap records, so areas paused because
   * of those failures are searched again. Real gaps are detected again.
   */
  forgetFailedSearches() {
    this.tx(() => {
      this.db.prepare("DELETE FROM search_log WHERE status = 'error' AND id NOT IN (SELECT search_id FROM credit_ledger)").run();
      this.db.prepare('DELETE FROM gaps').run();
    });
  }

  /** Cached answers of past explore and deals searches, with what each search asked for. */
  cachedDiscovery(sinceIso: string) {
    const rows = this.db.prepare(`SELECT s.at, s.provider, s.engine, s.region, q.payload FROM search_log s JOIN query_cache q ON q.key = s.cache_key
      WHERE s.at >= ? AND s.engine IN ('explore', 'deals') AND s.status IN ('ok', 'partial') ORDER BY s.at`).all(sinceIso) as Row[];
    return rows.map((r) => ({
      at: r.at as string, provider: r.provider as string, engine: r.engine as 'explore' | 'deals', region: r.region as RegionId | null,
      items: (JSON.parse(r.payload) as { items: unknown[] }).items,
    }));
  }

  hasCandidate(dest: string, windowMonths: number, tripType: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM candidates WHERE dest = ? AND window_months = ? AND trip_type = ? LIMIT 1').get(dest, windowMonths, tripType);
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ------------------------------------------------------------ cache
  getCache(key: string, maxAgeHours: number, now: string): { status: ResultStatus; payload: unknown } | null {
    const r = this.db.prepare('SELECT * FROM query_cache WHERE key = ?').get(key) as Row | undefined;
    if (!r) return null;
    if (Date.parse(now) - Date.parse(r.fetched_at) > maxAgeHours * 3600e3) return null;
    return { status: r.status, payload: JSON.parse(r.payload) };
  }

  putCache(key: string, provider: string, engine: Engine, status: ResultStatus, payload: unknown, now: string) {
    this.db.prepare('INSERT OR REPLACE INTO query_cache VALUES (?, ?, ?, ?, ?, ?)').run(key, provider, engine, now, status, JSON.stringify(payload));
  }

  // ------------------------------------------------------------ searches & credits
  logSearch(e: SearchLogEntry): number {
    const period = periodOf(e.at);
    return this.tx(() => {
      const r = this.db.prepare(`INSERT INTO search_log (at, period, provider, engine, stage, origins, region, dest, window_months, cache_key, status, results, dropped, credits, cached, message, candidate_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        e.at, period, e.provider, e.engine, e.stage, e.origins.join(','), e.region, e.dest, e.windowMonths, e.cacheKey,
        e.status, e.results, e.dropped, e.credits, e.cached ? 1 : 0, e.message ?? null, e.candidateId ?? null,
      );
      const id = Number(r.lastInsertRowid);
      for (const [acct, c] of Object.entries(e.charge)) {
        if (c) this.db.prepare('INSERT INTO credit_ledger VALUES (?, ?, ?, ?)').run(id, period, acct, c);
      }
      return id;
    });
  }

  spentByAccount(period: string): Record<LedgerAccount, number> {
    const out: Record<LedgerAccount, number> = { br_europe: 0, br_domestic: 0, other_intl: 0, recovery: 0 };
    for (const r of this.db.prepare('SELECT account, SUM(credits) c FROM credit_ledger WHERE period = ? GROUP BY account').all(period) as Row[]) {
      out[r.account as LedgerAccount] = r.c;
    }
    return out;
  }

  searches(sinceIso: string): Row[] {
    return this.db.prepare('SELECT * FROM search_log WHERE at >= ? ORDER BY at, id').all(sinceIso) as Row[];
  }

  /** Calls to a provider this month that it bills (failed ones aren't). */
  billedCalls(provider: string, period: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) n FROM search_log WHERE provider = ? AND period = ? AND status != 'error'").get(provider, period) as Row).n);
  }

  lastSearch(cacheKey: string): Row | undefined {
    return this.db.prepare('SELECT * FROM search_log WHERE cache_key = ? ORDER BY at DESC, id DESC LIMIT 1').get(cacheKey) as Row | undefined;
  }

  // ------------------------------------------------------------ observations
  /** How much price history there is so far. */
  historySummary(): { since: string | null; days: number; prices: number } {
    const r = this.db.prepare('SELECT MIN(day) since, COUNT(DISTINCT day) days, COUNT(*) prices FROM fare_history').get() as Row;
    return { since: r.since ?? null, days: Number(r.days), prices: Number(r.prices) };
  }

  /** Saves a route search's price range and history. A later search of the same trip updates the days it covers. */
  recordRoutePrices(q: FlightsQuery, found: FlightsResult, provider: string, now: string) {
    const leg = q.legs[0];
    const trip = [leg.from.join(','), leg.to.join(','), leg.date, q.kind === 'round_trip' ? q.returnDate ?? '' : '', q.adults] as const;
    const { insights, typicalRange } = found;
    if (!insights && !typicalRange) return;
    this.tx(() => {
      this.db.prepare('INSERT OR REPLACE INTO route_checks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(...trip, now.slice(0, 10), provider, insights?.lowest ?? null, insights?.level ?? null, typicalRange?.[0] ?? null, typicalRange?.[1] ?? null);
      const point = this.db.prepare('INSERT OR REPLACE INTO route_price_history VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const [day, price] of insights?.history ?? []) point.run(...trip, day, price, provider);
    });
  }

  /** The history that came with route searches: how many trips, and how far back. */
  routeHistorySummary(): { trips: number; prices: number; since: string | null } {
    const trips = this.db.prepare('SELECT COUNT(*) n FROM (SELECT DISTINCT origins, dest, depart_date, return_date, adults FROM route_checks)').get() as Row;
    const points = this.db.prepare('SELECT COUNT(*) n, MIN(day) since FROM route_price_history').get() as Row;
    return { trips: Number(trips.n), prices: Number(points.n), since: points.since ?? null };
  }

  addObservations(rows: ObservationRow[]) {
    const st = this.db.prepare(`INSERT INTO price_observations (observed_at, origin, origins, dest, dest_name, country, region, window_months, trip_type, depart_date, return_date, price, typical, stops, duration_min, provider, engine, link)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    // Cached sources repeat themselves every cycle: one row a day for the same fare is enough.
    const repeat = this.db.prepare(`DELETE FROM price_observations WHERE dest = ? AND window_months = ? AND trip_type = ? AND observed_at >= ?
      AND provider = ? AND origin IS ? AND depart_date = ? AND return_date IS ? AND price = ?`);
    this.tx(() => {
      for (const o of rows) {
        if (isCachedSource(o.provider)) repeat.run(o.dest, o.windowMonths, o.tripType, o.observedAt.slice(0, 10), o.provider, o.origin, o.departDate, o.returnDate, o.price);
        st.run(o.observedAt, o.origin, o.origins.join(','), o.dest, o.destName, o.country, o.region, o.windowMonths, o.tripType,
          o.departDate, o.returnDate, o.price, o.typical, o.stops, o.durationMin, o.provider, o.engine, o.link ?? null);
      }
    });
  }

  /** Prices for one destination, optionally narrowed to an origin, excluding the current cycle. */
  routePrices(dest: string, tripType: TripType, sinceIso: string, beforeIso: string, origin?: string | null): number[] {
    const sql = `SELECT price FROM price_observations WHERE dest = ? AND trip_type = ? AND observed_at >= ? AND observed_at < ? AND provider != 'travelpayouts'` + (origin ? ' AND (origin = ? OR origins LIKE ?)' : '');
    const args: (string | number)[] = [dest, tripType, sinceIso, beforeIso];
    if (origin) args.push(origin, `%${origin}%`);
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) => r.price);
  }

  regionPrices(region: RegionId, tripType: TripType, windowMonths: WindowMonths, sinceIso: string, beforeIso: string): number[] {
    return (this.db.prepare('SELECT price FROM price_observations WHERE region = ? AND trip_type = ? AND window_months = ? AND observed_at >= ? AND observed_at < ? AND provider != \'travelpayouts\'')
      .all(region, tripType, windowMonths, sinceIso, beforeIso) as Row[]).map((r) => r.price);
  }

  /** `cachedSinceIso` leaves out older rows from cached sources, which don't count towards what's usual. */
  observationsSince(sinceIso: string, region?: RegionId, cachedSinceIso = sinceIso): ObservationRow[] {
    const sql = `SELECT * FROM price_observations WHERE observed_at >= ? AND (provider != 'travelpayouts' OR observed_at >= ?)` + (region ? ' AND region = ?' : '');
    const rows = this.db.prepare(sql).all(...(region ? [sinceIso, cachedSinceIso, region] : [sinceIso, cachedSinceIso])) as Row[];
    return rows.map((r) => ({
      observedAt: r.observed_at, origin: r.origin, origins: String(r.origins).split(','), dest: r.dest, destName: r.dest_name,
      country: r.country, region: r.region, windowMonths: r.window_months, tripType: r.trip_type, departDate: r.depart_date,
      returnDate: r.return_date, price: r.price, typical: r.typical, stops: r.stops, durationMin: r.duration_min,
      provider: r.provider, engine: r.engine, link: r.link ?? null,
    }));
  }

  // ------------------------------------------------------------ candidates
  upsertCandidate(c: CandidateRow) {
    this.db.prepare(`INSERT OR REPLACE INTO candidates VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      c.id, c.createdAt, c.updatedAt, c.bucket, c.origin, c.origins.join(','), c.dest, c.destName, c.country, c.region,
      c.windowMonths, c.tripType, c.departDate, c.returnDate, c.price, c.baseline, c.baselineSource, c.score,
      c.unsolicited ? 1 : 0, c.unlistedGateway ? 1 : 0, c.provider, c.stops, c.durationMin, c.status, c.reason,
    );
  }

  setCandidateStatus(id: string, status: CandidateRow['status'], reason: string | null, now: string) {
    this.db.prepare('UPDATE candidates SET status = ?, reason = ?, updated_at = ? WHERE id = ?').run(status, reason, now, id);
  }

  candidate(id: string): CandidateRow | null {
    const r = this.db.prepare('SELECT * FROM candidates WHERE id = ?').get(id) as Row | undefined;
    return r ? toCandidate(r) : null;
  }

  candidates(where: { status?: CandidateRow['status']; bucket?: BucketId; since?: string } = {}): CandidateRow[] {
    const cond: string[] = [];
    const args: string[] = [];
    if (where.status) { cond.push('status = ?'); args.push(where.status); }
    if (where.bucket) { cond.push('bucket = ?'); args.push(where.bucket); }
    if (where.since) { cond.push('updated_at >= ?'); args.push(where.since); }
    const sql = 'SELECT * FROM candidates' + (cond.length ? ' WHERE ' + cond.join(' AND ') : '') + ' ORDER BY score DESC';
    return (this.db.prepare(sql).all(...args) as Row[]).map(toCandidate);
  }

  /** Was this destination already promoted (or detailed) recently? */
  recentlyPromoted(dest: string, windowMonths: number, sinceIso: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM candidates WHERE dest = ? AND window_months = ? AND status IN ('promoted','detailed') AND updated_at >= ? LIMIT 1`)
      .get(dest, windowMonths, sinceIso);
  }

  // ------------------------------------------------------------ deals
  putDeal(d: DealRow) {
    this.db.prepare('INSERT OR REPLACE INTO deals VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      d.id, d.candidateId, d.createdAt, d.checkedAt, d.exceptional ? 1 : 0, d.bestTotal, d.conventionalTotal, d.baseline, JSON.stringify(d.comparison), d.status,
    );
  }

  deal(id: string): DealRow | null {
    const r = this.db.prepare('SELECT * FROM deals WHERE id = ?').get(id) as Row | undefined;
    return r ? toDeal(r) : null;
  }

  dealByCandidate(candidateId: string): DealRow | null {
    const r = this.db.prepare('SELECT * FROM deals WHERE candidate_id = ?').get(candidateId) as Row | undefined;
    return r ? toDeal(r) : null;
  }

  deals(status: 'live' | 'expired' = 'live'): DealRow[] {
    return (this.db.prepare('SELECT * FROM deals WHERE status = ? ORDER BY checked_at DESC').all(status) as Row[]).map(toDeal);
  }

  // ------------------------------------------------------------ gateways
  ensureSeedGateways(seed: { code: string; city: string; country: string }[]) {
    const st = this.db.prepare(`INSERT OR IGNORE INTO gateways VALUES (?, ?, ?, 'seed', NULL, NULL)`);
    for (const g of seed) st.run(g.code, g.city, g.country);
  }

  gateways(): { code: string; city: string; country: string | null; source: 'seed' | 'promoted'; promotedAt: string | null; reason: string | null }[] {
    return (this.db.prepare('SELECT * FROM gateways ORDER BY source DESC, code').all() as Row[]).map((r) => ({
      code: r.code, city: r.city, country: r.country, source: r.source, promotedAt: r.promoted_at, reason: r.reason,
    }));
  }

  promoteGateway(code: string, city: string, country: string | null, reason: string, now: string) {
    this.db.prepare(`INSERT OR IGNORE INTO gateways VALUES (?, ?, ?, 'promoted', ?, ?)`).run(code, city, country, now, reason);
  }

  // ------------------------------------------------------------ gaps
  gap(key: string): GapRow | null {
    const r = this.db.prepare('SELECT * FROM gaps WHERE key = ?').get(key) as Row | undefined;
    return r ? toGap(r) : null;
  }

  gaps(): GapRow[] {
    return (this.db.prepare(`SELECT * FROM gaps WHERE status != 'resolved' ORDER BY streak DESC`).all() as Row[]).map(toGap);
  }

  putGap(g: GapRow) {
    this.db.prepare('INSERT OR REPLACE INTO gaps VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      g.key, g.airport, g.region, g.provider, g.windowMonths, g.streak, g.runs, g.lastOkAt, g.status, g.evidence, g.action, g.updatedAt,
    );
  }

  // ------------------------------------------------------------ budget
  allocations(period: string): Partial<Record<BucketId, number>> {
    const out: Partial<Record<BucketId, number>> = {};
    for (const r of this.db.prepare('SELECT bucket, share FROM budget_allocations WHERE period = ?').all(period) as Row[]) out[r.bucket as BucketId] = r.share;
    return out;
  }

  setAllocation(period: string, bucket: BucketId, share: number, now: string) {
    this.db.prepare('INSERT OR REPLACE INTO budget_allocations VALUES (?, ?, ?, ?)').run(period, bucket, share, now);
  }

  logReallocation(at: string, period: string, bucket: BucketId, oldShare: number, newShare: number, reason: string) {
    this.db.prepare('INSERT INTO budget_reallocations (at, period, bucket, old_share, new_share, reason) VALUES (?, ?, ?, ?, ?, ?)').run(at, period, bucket, oldShare, newShare, reason);
  }

  reallocations(period: string): { at: string; bucket: string; from: number; to: number; reason: string }[] {
    return (this.db.prepare('SELECT * FROM budget_reallocations WHERE period = ? ORDER BY id DESC').all(period) as Row[]).map((r) => ({
      at: r.at, bucket: r.bucket, from: r.old_share, to: r.new_share, reason: r.reason,
    }));
  }

  // ------------------------------------------------------------ prefs & notifications
  prefs(fallback: UserPrefs): UserPrefs {
    const r = this.db.prepare('SELECT json FROM user_prefs WHERE id = 1').get() as Row | undefined;
    return r ? { ...fallback, ...JSON.parse(r.json) } : fallback;
  }

  setPrefs(p: UserPrefs) {
    this.db.prepare('INSERT OR REPLACE INTO user_prefs VALUES (1, ?)').run(JSON.stringify(p));
  }

  notify(at: string, dealId: string, title: string, body: string) {
    this.db.prepare('INSERT INTO notifications (at, deal_id, title, body) VALUES (?, ?, ?, ?)').run(at, dealId, title, body);
  }

  notifications(): { id: number; at: string; dealId: string; title: string; body: string; read: boolean }[] {
    return (this.db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 100').all() as Row[]).map((r) => ({
      id: r.id, at: r.at, dealId: r.deal_id, title: r.title, body: r.body, read: !!r.read,
    }));
  }
}

function toCandidate(r: Row): CandidateRow {
  return {
    id: r.id, createdAt: r.created_at, updatedAt: r.updated_at, bucket: r.bucket, origin: r.origin, origins: String(r.origins).split(','),
    dest: r.dest, destName: r.dest_name, country: r.country, region: r.region, windowMonths: r.window_months, tripType: r.trip_type,
    departDate: r.depart_date, returnDate: r.return_date, price: r.price, baseline: r.baseline, baselineSource: r.baseline_source,
    score: r.score, unsolicited: !!r.unsolicited, unlistedGateway: !!r.unlisted_gateway, provider: r.provider, stops: r.stops,
    durationMin: r.duration_min, status: r.status, reason: r.reason,
  };
}

function toDeal(r: Row): DealRow {
  return {
    id: r.id, candidateId: r.candidate_id, createdAt: r.created_at, checkedAt: r.checked_at, exceptional: !!r.exceptional,
    bestTotal: r.best_total, conventionalTotal: r.conventional_total, baseline: r.baseline, comparison: JSON.parse(r.comparison), status: r.status,
  };
}

function toGap(r: Row): GapRow {
  return {
    key: r.key, airport: r.airport, region: r.region, provider: r.provider, windowMonths: r.window_months, streak: r.streak,
    runs: r.runs, lastOkAt: r.last_ok_at, status: r.status, evidence: r.evidence, action: r.action, updatedAt: r.updated_at,
  };
}
