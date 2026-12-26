// Single entry point for provider calls. Adds what every call needs:
// cache lookup (no repeat queries inside the freshness window), the budget
// check, logging of status/credits for coverage metrics, and fallback to the
// next provider on error.

import { createHash } from 'node:crypto';
import type { Engine, LedgerAccount, RegionId, Stage, WindowMonths } from '../../shared/types';
import type { Budget } from '../budget/allocator';
import type { Config } from '../config/load';
import type { Store } from '../store/db';
import type { DealsQuery, ExploreQuery, FareObservation, FlightProvider, FlightsQuery, FlightsResult, ProviderResponse } from './types';

export interface CallMeta {
  stage: Stage;
  origins: string[];
  region: RegionId | null;
  dest?: string | null;
  windowMonths?: WindowMonths | null;
  candidateId?: string;
  /** Ledger account to charge, or a function splitting credits by results. */
  account: LedgerAccount | ((items: unknown[], credits: number) => Partial<Record<LedgerAccount, number>>);
  /** Account whose budget gates the call (defaults to `account` when it's a string). */
  gateAccount?: LedgerAccount;
  /** Use exactly this provider (gap recovery). */
  provider?: string;
  /** Skip these providers. */
  exclude?: string[];
  /** Try the next provider on error. Default true. */
  fallback?: boolean;
}

export type HubResult<T> = ProviderResponse<T> & { provider: string | null; skipped?: 'budget' | 'no_provider' };

export class ProviderHub {
  private byId = new Map<string, FlightProvider>();

  constructor(
    providers: FlightProvider[],
    private cfg: Config,
    private store: Store,
    private budget: Budget,
    private clock: () => string,
  ) {
    for (const p of providers) this.byId.set(p.id, p);
  }

  providers(engine: Engine): FlightProvider[] {
    const order = this.cfg.providers.order[engine];
    const listed = order.map((id) => this.byId.get(id)).filter((p): p is FlightProvider => !!p && p.engines.has(engine));
    const rest = [...this.byId.values()].filter((p) => p.engines.has(engine) && !order.includes(p.id));
    return [...listed, ...rest].filter((p) => !p.free);
  }

  /** Sources that cost nothing, asked in addition to the paid ones. */
  freeProviders(engine: Engine): string[] {
    return [...this.byId.values()].filter((p) => p.free && p.engines.has(engine)).map((p) => p.id);
  }

  providerIds(): string[] {
    return [...this.byId.keys()];
  }

  explore(q: ExploreQuery, meta: CallMeta) {
    return this.run<FareObservation>('explore', q, meta, (p) => p.explore!(q));
  }
  deals(q: DealsQuery, meta: CallMeta) {
    return this.run<FareObservation>('deals', q, meta, (p) => p.deals!(q));
  }
  async flights(q: FlightsQuery, meta: CallMeta) {
    const res = await this.run<FlightsResult>('flights', q, meta, (p) => p.flights!(q));
    // A fresh search of a simple trip carries the provider's history for it: keep what we paid for.
    const found = res.items[0];
    if (found && !res.cached && res.provider && q.kind !== 'multi_city' && !q.bookingToken && !q.departureToken && q.bags === 0) {
      this.store.recordRoutePrices(q, found, res.provider, this.clock());
    }
    return res;
  }

  static cacheKey(provider: string, engine: Engine, q: unknown): string {
    return createHash('sha256').update(`${provider}|${engine}|${stable(q)}`).digest('hex').slice(0, 32);
  }

  private async run<T>(engine: Engine, q: unknown, meta: CallMeta, call: (p: FlightProvider) => Promise<ProviderResponse<T>>): Promise<HubResult<T>> {
    let candidates = meta.provider ? [this.byId.get(meta.provider)].filter((p): p is FlightProvider => !!p && p.engines.has(engine)) : this.providers(engine);
    if (meta.exclude) candidates = candidates.filter((p) => !meta.exclude!.includes(p.id));
    if (!candidates.length) return { status: 'error', items: [], credits: 0, dropped: 0, cached: false, message: `no provider for ${engine}`, provider: null, skipped: 'no_provider' };

    const cost = this.cfg.budget.creditsPerSearch[engine];
    const gate = meta.gateAccount ?? (typeof meta.account === 'string' ? meta.account : null);
    let last: HubResult<T> | null = null;

    for (const p of candidates) {
      const now = this.clock();
      const key = ProviderHub.cacheKey(p.id, engine, q);
      const hit = this.store.getCache(key, this.cfg.cache.freshnessHours[engine], now);
      if (hit) {
        const res = hit.payload as ProviderResponse<T>;
        return { ...res, credits: 0, cached: true, provider: p.id };
      }
      if (!p.free && gate && !this.budget.canSpend(gate, cost, now)) {
        return { status: 'error', items: [], credits: 0, dropped: 0, cached: false, message: `budget exhausted for ${gate}`, provider: p.id, skipped: 'budget' };
      }
      const res = await call(p);
      const charge = typeof meta.account === 'string' ? (res.credits ? { [meta.account]: res.credits } : {}) : res.credits ? meta.account(res.items, res.credits) : {};
      this.store.logSearch({
        at: now, provider: p.id, engine, stage: meta.stage, origins: meta.origins, region: meta.region, dest: meta.dest ?? null,
        windowMonths: meta.windowMonths ?? null, cacheKey: key, status: res.status, results: res.items.length, dropped: res.dropped,
        credits: res.credits, cached: false, message: res.message, candidateId: meta.candidateId, charge,
      });
      // Cache answers with data, and empties (so we don't pay twice for the same gap). Never cache errors.
      if (res.status !== 'error') this.store.putCache(key, p.id, engine, res.status, res, now);
      last = { ...res, provider: p.id };
      if (res.status !== 'error' || meta.fallback === false) return last;
    }
    return last!;
  }
}

/** JSON with sorted keys, so equal queries hash equally. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${k}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
