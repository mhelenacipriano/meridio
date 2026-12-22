// A second opinion on one exact trip from Skyscanner, through Omkar Cloud's
// scraper API (free plan: 1,000 calls a month). Only runs when someone asks.

import { createHash } from 'node:crypto';
import type { CompareResponse, CompareSeller } from '../../shared/types';
import { defaultHttpGet, type HttpGet } from '../providers/types';
import { periodOf, type Store } from '../store/db';

const API = 'https://skyscanner-scraper.omkar.cloud/flights/search-roundtrip';
const PROVIDER = 'skyscanner';

export interface Trip { from: string; to: string; departDate: string; returnDate: string }

export class SkyscannerCompare {
  private http: HttpGet;
  private running = new Map<string, Promise<CompareResponse>>();

  constructor(
    private opts: { apiKey: string; monthlyCalls: number; cacheHours: number; currency: string; market: string; locale: string; http?: HttpGet },
    private store: Store,
    private clock: () => string,
  ) {
    this.http = opts.http ?? defaultHttpGet;
  }

  compare(trip: Trip): Promise<CompareResponse> {
    const key = createHash('sha256').update(`${PROVIDER}|${trip.from}|${trip.to}|${trip.departDate}|${trip.returnDate}`).digest('hex').slice(0, 32);
    const running = this.running.get(key);
    if (running) return running;
    const p = this.run(key, trip).finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }

  /** Calls used this month. Failed calls aren't billed, so they aren't counted. */
  used(): number {
    return this.store.billedCalls(PROVIDER, periodOf(this.clock()));
  }

  private async run(key: string, trip: Trip): Promise<CompareResponse> {
    const now = this.clock();
    const hit = this.store.getCache(key, this.opts.cacheHours, now);
    if (hit) return hit.payload as CompareResponse;
    if (this.used() >= this.opts.monthlyCalls) return { state: 'unavailable', message: "This month's free Skyscanner lookups are used up." };

    const qs = new URLSearchParams({
      origin: trip.from, destination: trip.to, depart_date: trip.departDate, return_date: trip.returnDate,
      currency: this.opts.currency, market: this.opts.market, locale: this.opts.locale, sort: 'cheapest', max_results: '5', max_poll_seconds: '30',
    });
    const log = (status: 'ok' | 'empty' | 'error', results: number, message?: string) => this.store.logSearch({
      at: now, provider: PROVIDER, engine: 'flights', stage: 'compare', origins: [trip.from], region: null, dest: trip.to,
      windowMonths: null, cacheKey: key, status, results, dropped: 0, credits: 0, cached: false, message, charge: {},
    });
    const fail = (message: string, detail: string): CompareResponse => {
      log('error', 0, detail);
      console.warn(`[atalho] skyscanner: ${detail}`);
      return { state: 'unavailable', message };
    };

    let body: unknown;
    try {
      const res = await this.http(`${API}?${qs}`, 60_000, { 'API-Key': this.opts.apiKey });
      body = await res.json();
      if (res.status !== 200) {
        const code = String((body as { code?: unknown })?.code ?? res.status);
        const message = res.status === 429 ? 'Skyscanner is over its limit right now. Try again later.'
          : res.status === 401 || res.status === 402 || res.status === 403 ? "The Skyscanner lookup isn't set up correctly (check the key and that the free plan is activated)."
            : "Skyscanner didn't answer. Try again later.";
        return fail(message, `HTTP ${res.status} ${code}`);
      }
    } catch (e) {
      return fail("Skyscanner didn't answer. Try again later.", (e as Error).message);
    }

    const out = parse(body, this.opts.currency, now);
    log(out.state === 'ok' ? 'ok' : 'empty', out.state === 'ok' ? 1 : 0);
    this.store.putCache(key, PROVIDER, 'flights', out.state === 'ok' ? 'ok' : 'empty', out, now);
    return out;
  }
}

interface Money { amount?: number; currency?: string }
interface Itinerary {
  price?: Money;
  stop_count?: number;
  legs?: { carriers?: { name?: string }[] }[];
  booking_options?: { agents?: { name?: string; is_airline?: boolean; price?: Money; link?: string }[] }[];
}

/** The cheapest itinerary and who sells it. */
export function parse(body: unknown, currency: string, now: string): CompareResponse {
  const results = (body as { results?: Itinerary[] })?.results;
  const priced = (Array.isArray(results) ? results : []).filter((r) => typeof r.price?.amount === 'number' && (!r.price.currency || r.price.currency === currency));
  if (!priced.length) return { state: 'unavailable', message: 'Skyscanner has no price for these dates.' };
  const best = priced.reduce((a, b) => (b.price!.amount! < a.price!.amount! ? b : a));
  const sellers: CompareSeller[] = (best.booking_options ?? []).flatMap((o) => o.agents ?? [])
    .filter((a) => a.name && typeof a.price?.amount === 'number' && a.link?.startsWith('https://'))
    .map((a) => ({ name: a.name!, price: a.price!.amount!, link: a.link!, airline: !!a.is_airline }))
    .sort((a, b) => a.price - b.price)
    .slice(0, 3);
  const airlines = [...new Set((best.legs ?? []).flatMap((l) => l.carriers ?? []).map((c) => c.name).filter((n): n is string => !!n))];
  return { state: 'ok', price: best.price!.amount!, airlines, stops: typeof best.stop_count === 'number' ? best.stop_count : null, sellers, fetchedAt: now };
}
