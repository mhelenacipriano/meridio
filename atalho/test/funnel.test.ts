import { describe, expect, it } from 'vitest';
import { detectGaps, trailingStreak, type ComboHistory } from '../src/server/coverage/gaps';
import { metrics } from '../src/server/coverage/metrics';
import { windowFor } from '../src/server/funnel/baseline';
import { departureGroups, farMonths } from '../src/server/funnel/stage1';
import { FunnelGateError, runStage3 } from '../src/server/funnel/stage3';
import { MockProvider } from '../src/server/providers/mock';
import { feed } from '../src/server/views';
import type { CandidateRow } from '../src/server/store/db';
import type { FlightProvider, FlightsQuery } from '../src/server/providers/types';
import { fakeClock, makeDiscovery, seg, testConfig } from './helpers';

describe('funnel gating', () => {
  it('refuses Stage 3 for candidates that did not pass Stage 2', async () => {
    const { d, store, cfg, clock } = makeDiscovery();
    await d.runCycle();
    const rejected = store.candidates({ status: 'rejected' })[0];
    expect(rejected).toBeTruthy();
    await expect(runStage3(cfg, store, d.hub, rejected, d.prefs(), clock())).rejects.toBeInstanceOf(FunnelGateError);
    await expect(runStage3(cfg, store, d.hub, { ...rejected, status: 'new' }, d.prefs(), clock())).rejects.toBeInstanceOf(FunnelGateError);
  });

  it('runs Stage 3 searches only for promoted candidates', async () => {
    const { d, store } = makeDiscovery();
    const s = await d.runCycle();
    expect(s.stage2.promoted).toBeGreaterThan(0);
    const stage3 = store.searches('2000-01-01').filter((r) => r.stage === 'stage3');
    expect(stage3.length).toBeGreaterThan(0);
    for (const r of stage3) {
      const c = store.candidate(r.candidate_id);
      expect(c, `stage 3 search without candidate`).toBeTruthy();
      expect(['detailed', 'failed']).toContain(c!.status);
      expect(c!.reason ?? '').not.toMatch(/needs|duplicate|cap/);
    }
    // Every Stage 1 query precedes any Stage 3 query in the cycle.
    const all = store.searches('2000-01-01');
    const firstS3 = all.findIndex((r) => r.stage === 'stage3');
    expect(all.slice(firstS3).some((r) => r.stage === 'stage1')).toBe(false);
  });

  // Scripted fares: FOR→LIS 6000 one ticket; FOR→VCP 500; VCP→LIS 3000. Anything else is empty.
  function scripted() {
    const fares: Record<string, { price: number; dep: string; arr: string }> = {
      'FOR-LIS': { price: 6000, dep: '10:00', arr: '22:00' },
      'FOR-VCP': { price: 500, dep: '09:00', arr: '12:30' },
      'VCP-LIS': { price: 3000, dep: '18:00', arr: '07:00' },
    };
    const queries: string[] = [];
    const stub: FlightProvider = {
      id: 'stub', engines: new Set(['flights']),
      async flights(q: FlightsQuery) {
        const leg = q.legs[0];
        queries.push(`${leg.from.join(',')}-${leg.to.join(',')}`);
        const key = leg.from.map((f) => `${f}-${leg.to[0]}`).find((k) => fares[k]);
        if (!key) return { status: 'empty', items: [], credits: 1, dropped: 0, cached: false };
        const f = fares[key];
        const [a, b] = key.split('-');
        const arrDate = new Date(Date.parse(leg.date) + (f.arr < f.dep ? 864e5 : 0)).toISOString().slice(0, 10);
        const option = { segments: [seg(a, b, `${leg.date} ${f.dep}`, `${arrDate} ${f.arr}`)], price: f.price, totalDurationMin: 0, layovers: [], bookingToken: null };
        return { status: 'ok', items: [{ options: [option], typicalRange: null }], credits: 1, dropped: 0, cached: false };
      },
    };
    const env = makeDiscovery({ providers: [stub] });
    const cand: CandidateRow = {
      id: 'c-vcp-lis', createdAt: env.clock(), updatedAt: env.clock(), bucket: 'br_europe', origin: 'VCP', origins: ['VCP'], dest: 'LIS', destName: 'Lisbon',
      country: 'PT', region: 'europe', windowMonths: 3, tripType: 'one_way', departDate: '2027-02-10', returnDate: null, price: 3000,
      baseline: 5000, baselineSource: 'seed', score: 1, unsolicited: false, unlistedGateway: false, provider: 'stub', stops: 0, durationMin: 780,
      status: 'promoted', reason: null,
    };
    env.store.upsertCandidate(cand);
    const run = (homeAirports: string[]) => runStage3(env.cfg, env.store, env.d.hub, cand, { ...env.d.prefs(), homeAirports }, env.clock());
    return { queries, run };
  }

  it('prices A from the user\'s home airport and offers the cheap origin as domestic positioning (C)', async () => {
    const { queries, run } = scripted();
    const r = await run(['FOR']);
    const kinds = r.comparison!.strategies.map((s) => s.kind);
    expect(kinds).toEqual(expect.arrayContaining(['conventional', 'positioning']));
    const a = r.comparison!.strategies.find((s) => s.kind === 'conventional')!;
    const c = r.comparison!.strategies.find((s) => s.kind === 'positioning')!;
    expect(a.legs[0].from).toBe('FOR');
    expect(c.legs.map((l) => l.from)).toEqual(['FOR', 'VCP']);
    expect(c.separateTickets).toBe(true);
    expect(c.best).toBe(true);
    // The discovered VCP→LIS ticket is reused as C's international leg: three searches, not four.
    expect(queries).toEqual(['VCP-LIS', 'FOR-LIS', 'FOR-VCP']);
  });

  it('falls back to the discovered origin when nothing is found from home', async () => {
    const { queries, run } = scripted();
    const r = await run(['NAT']);
    expect(queries.slice(0, 2)).toEqual(['VCP-LIS', 'NAT-LIS']);
    expect(r.comparison!.strategies[0].legs[0].from).toBe('VCP');
  });

  it('keeps A on the discovered origin when it is already a home airport', async () => {
    const { queries, run } = scripted();
    await run(['VCP', 'FOR']);
    expect(queries).toEqual(['VCP-LIS']);
  });

  it('respects the per-candidate Stage 3 credit cap', async () => {
    const cfg = testConfig({ funnel: { maxStage3CreditsPerCandidate: 2 } });
    const { d, store } = makeDiscovery({ cfg });
    await d.runCycle();
    const per = new Map<string, number>();
    for (const r of store.searches('2000-01-01').filter((r) => r.stage === 'stage3')) per.set(r.candidate_id, (per.get(r.candidate_id) ?? 0) + r.credits);
    for (const v of per.values()) expect(v).toBeLessThanOrEqual(2);
  });

  it('does not repeat identical queries inside the freshness window', async () => {
    const mock = new MockProvider({ today: '2026-12-11' });
    const { d } = makeDiscovery({ providers: [mock] });
    await d.runCycle();
    const n = mock.calls.filter((c) => c.engine !== 'flights').length;
    await d.runCycle();
    expect(mock.calls.filter((c) => c.engine !== 'flights').length).toBe(n);
  });
});

describe('acceptance', () => {
  it('a user with no destination and no dates gets Brazil → Europe candidates from region-level discovery', async () => {
    const mock = new MockProvider({ today: '2026-12-11' });
    const { d, store } = makeDiscovery({ providers: [mock] });
    d.store.setPrefs({ ...d.prefs(), preferredRegions: [], preferredDestinations: [], preferredCountries: [] });
    await d.runCycle();
    const europeExplore = mock.calls.filter((c) => c.engine === 'explore' && (c.q as { arrivalArea?: string }).arrivalArea === '/m/02j9z');
    expect(europeExplore.length).toBeGreaterThan(0);
    const eu = store.candidates({ bucket: 'br_europe' }).filter((c) => c.status === 'detailed');
    expect(eu.length).toBeGreaterThan(0);
    const f = feed(d, { region: 'europe', airports: 'any', window: 12, trip: 'round_trip', separateTickets: true });
    expect(f.deals.length).toBeGreaterThan(0);
  });

  it('discovers from every enabled airport, including regional ones', async () => {
    const mock = new MockProvider({ today: '2026-12-11' });
    const { d, cfg } = makeDiscovery({ providers: [mock] });
    await d.runCycle();
    const searched = new Set(mock.calls.flatMap((c) => (c.q as { origins?: string[]; origin?: string }).origins ?? [(c.q as { origin: string }).origin]));
    for (const a of cfg.brAirports.filter((x) => x.enabled)) expect(searched.has(a.code)).toBe(true);
    expect(cfg.brAirports.some((a) => a.tier === 'regional' && searched.has(a.code))).toBe(true);
    // Every explore group mixes in at least one airport of each tier where possible.
    expect(departureGroups(cfg).every((g) => g.length <= cfg.funnel.exploreDepartureGroupSize)).toBe(true);
  });

  it('surfaces non-listed European airports and promotes frequently cheap ones', async () => {
    const clock = fakeClock();
    const { d, store, cfg } = makeDiscovery({ clock, cfg: testConfig({ gatewayPromotion: { minCheapHits: 2 } }) });
    expect(store.gateways().some((g) => g.code === 'PRG')).toBe(false);
    const promoted: string[] = [];
    for (let day = 0; day < 3; day++) {
      const s = await d.runCycle();
      promoted.push(...s.gatewaysPromoted);
      clock.advanceHours(24);
    }
    const unlisted = store.candidates().filter((c) => c.unlistedGateway);
    expect(unlisted.length).toBeGreaterThan(0);
    expect(promoted.length).toBeGreaterThan(0);
    const g = store.gateways().find((x) => x.code === promoted[0])!;
    expect(g.source).toBe('promoted');
    expect(g.reason).toMatch(/cheap on \d+ days/);
    expect(cfg.gateways.some((x) => x.code === g.code)).toBe(false);
  });

  it('returns A/B/C comparisons with cost breakdown, time, risk and labels', async () => {
    const { d, store } = makeDiscovery();
    for (let i = 0; i < 2; i++) await d.runCycle();
    const deals = store.deals();
    expect(deals.length).toBeGreaterThan(0);
    for (const deal of deals) {
      for (const s of deal.comparison.strategies) {
        expect(s.costs.map((c) => c.kind)).toEqual(expect.arrayContaining(['fare', 'baggage', 'transfer', 'overnight']));
        expect(s.total).toBeGreaterThan(0);
        expect(s.doorToDoorMin).toBeGreaterThan(0);
        expect(['Low', 'Medium', 'High']).toContain(s.risk);
        for (const l of s.legs) { expect(l.provider).toBeTruthy(); expect(l.source).toBeTruthy(); }
        if (s.tickets > 1) {
          expect(s.separateTickets).toBe(true);
          expect(s.risks.find((r) => r.key === 'no_protection')).toBeTruthy();
          expect(s.connections.some((c) => c.selfTransfer)).toBe(true);
        }
      }
    }
    const multi = deals.filter((x) => x.comparison.strategies.length > 1);
    expect(multi.length).toBeGreaterThan(0);
    // Separate-ticket cards are labeled in the feed.
    const f = feed(d, { region: 'europe', airports: 'any', window: 12, trip: 'round_trip', separateTickets: true });
    for (const c of f.deals) if (c.selfTransfer) expect(c.tags).toContain('Self-transfer');
  });
});

describe('coverage', () => {
  const runs = (...s: ('ok' | 'empty' | 'error')[]) => s.map((status, i) => ({ at: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z`, status }));
  const cfg = testConfig();
  const h = (r: ComboHistory['runs'], provider = 'p1'): ComboHistory => ({ airport: 'BSB', region: 'africa', provider, windowMonths: 6, runs: r });

  it('counts trailing empty/error runs', () => {
    expect(trailingStreak(runs('ok', 'empty', 'error', 'empty')).streak).toBe(3);
    expect(trailingStreak(runs('empty', 'ok')).streak).toBe(0);
  });

  it('confirms a gap and picks an alternative provider first', () => {
    const out = detectGaps(cfg, [h(runs('empty', 'empty', 'empty', 'empty', 'empty'))], () => ({ found: true, text: 'x', narrowTarget: { dest: 'CPT', date: '2027-01-10' } }), ['p1', 'p2'], () => null, '2026-12-11T00:00:00Z');
    expect(out[0].plan).toEqual({ kind: 'alternate_provider', provider: 'p2' });
    expect(out[0].gap.status).toBe('recovering');
  });

  it('falls back to a narrower targeted search when no other provider can help', () => {
    const out = detectGaps(cfg, [h(runs('error', 'empty', 'empty', 'empty', 'empty'))], () => ({ found: true, text: 'others have fares', narrowTarget: { dest: 'CPT', date: '2027-01-10' } }), ['p1'], () => null, '2026-12-11T00:00:00Z');
    expect(out[0].plan).toEqual({ kind: 'narrow', dest: 'CPT', date: '2027-01-10' });
  });

  it('pauses (does not declare "no flights") when no source shows inventory', () => {
    const out = detectGaps(cfg, [h(runs('empty', 'empty', 'empty', 'empty', 'empty'))], () => ({ found: false, text: 'no source shows inventory yet', narrowTarget: null }), ['p1'], () => null, '2026-12-11T00:00:00Z');
    expect(out[0].plan.kind).toBe('pause');
    expect(out[0].gap.status).toBe('paused');
  });

  it('does not flag short streaks, and resolves gaps when results return', () => {
    expect(detectGaps(cfg, [h(runs('empty', 'empty'))], () => ({ found: true, text: '', narrowTarget: null }), ['p1'], () => null, 'n')).toEqual([]);
    const prev = { key: 'BSB|africa|p1|6', airport: 'BSB', region: 'africa' as const, provider: 'p1', windowMonths: 6 as const, streak: 6, runs: 6, lastOkAt: null, status: 'open' as const, evidence: '', action: '', updatedAt: 'x' };
    const out = detectGaps(cfg, [h(runs('empty', 'ok'))], () => ({ found: true, text: '', narrowTarget: null }), ['p1'], () => prev, 'n');
    expect(out[0].gap.status).toBe('resolved');
  });

  it('end to end: a persistent gap triggers recovery charged to the capped recovery pool', async () => {
    const clock = fakeClock();
    const today = clock().slice(0, 10);
    const gappy = new MockProvider({ id: 'gappy', today, emptyFor: [{ origin: 'BSB', region: 'africa' }] });
    const other = new MockProvider({ id: 'other', today });
    const cfg = testConfig({ coverage: { gapMinStreak: 3 }, funnel: { exploreDepartureGroupSize: 1 }, cache: { freshnessHours: { explore: 1, deals: 1, flights: 1 } } });
    const { d, store } = makeDiscovery({ cfg, clock, providers: [gappy, other] });
    for (let i = 0; i < 4; i++) { await d.runCycle(); clock.advanceHours(6); }
    const gaps = store.gaps().filter((g) => g.airport === 'BSB' && g.region === 'africa');
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps[0].action).toMatch(/Try other/);
    expect(other.calls.some((c) => c.engine === 'explore')).toBe(true);
    const spent = store.spentByAccount(clock().slice(0, 7));
    expect(spent.recovery).toBeGreaterThan(0);
    expect(spent.recovery).toBeLessThanOrEqual(d.budget.recoveryCredits());
    // Recovery searches never charge discovery buckets.
    const rec = store.searches('2000-01-01').filter((s) => s.stage === 'recovery').map((s) => s.id);
    const charged = store.db.prepare(`SELECT DISTINCT account FROM credit_ledger WHERE search_id IN (${rec.join(',') || 0})`).all() as { account: string }[];
    expect(charged.map((c) => c.account)).toEqual(['recovery']);
  });

  it('records metrics per airport, region, provider and window', async () => {
    const { d, store, cfg } = makeDiscovery();
    await d.runCycle();
    for (const dim of ['airport', 'region', 'provider', 'window'] as const) {
      const rows = metrics(cfg, store, '2000-01-01', dim);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r).toHaveProperty('searches');
        expect(r).toHaveProperty('empty');
        expect(r).toHaveProperty('errors');
        expect(r).toHaveProperty('dealsPer1k');
      }
    }
  });
});

describe('windows', () => {
  it('maps departure dates to the smallest window', () => {
    const t = '2026-12-11T12:00:00Z';
    expect(windowFor('2026-12-30', t, [1, 3, 6, 9, 12])).toBe(1);
    expect(windowFor('2027-01-05', t, [1, 3, 6, 9, 12])).toBe(1);
    expect(windowFor('2027-01-20', t, [1, 3, 6, 9, 12])).toBe(3);
    expect(windowFor('2027-08-01', t, [1, 3, 6, 9, 12])).toBe(9);
    expect(windowFor('2028-01-01', t, [1, 3, 6, 9, 12])).toBe(null);
  });

  it('plans months 7–12 ahead for the 9 and 12 month windows', () => {
    const f = farMonths('2026-12-11T00:00:00Z');
    expect(f.map((x) => x.month)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(f.map((x) => x.window)).toEqual([9, 9, 9, 12, 12, 12]);
  });
});
