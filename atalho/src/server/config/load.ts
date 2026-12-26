import { existsSync, readFileSync } from 'node:fs';
import { defaults, type Config } from './defaults';

export type { Config } from './defaults';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const keyOf = (v: unknown): string | null =>
  isObj(v) ? (typeof v.code === 'string' ? v.code : typeof v.id === 'string' ? v.id : null) : null;

/**
 * Deep merge. Arrays of keyed objects (`code` or `id`, e.g. airports, regions,
 * gateways) merge element by element, with new keys appended; other arrays
 * and values replace the base.
 */
export function merge<T>(base: T, over: unknown): T {
  if (Array.isArray(base) && Array.isArray(over) && base.length && over.length && [...base, ...over].every((v) => keyOf(v) !== null)) {
    const out = base.slice();
    for (const v of over) {
      const i = out.findIndex((b) => keyOf(b) === keyOf(v));
      if (i >= 0) out[i] = merge(out[i], v); else out.push(v);
    }
    return out as T;
  }
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? merge(out[k], v) : v;
  return out as T;
}

export interface Secrets {
  serpapiKey: string | null;
  searchapiKey: string | null;
  travelpayoutsToken: string | null;
  omkarKey: string | null;
}

export function loadConfig(path = process.env.ATALHO_CONFIG ?? 'atalho.config.json', override?: unknown): Config {
  let cfg: Config = structuredClone(defaults);
  if (existsSync(path)) cfg = merge(cfg, JSON.parse(readFileSync(path, 'utf8')));
  if (process.env.ATALHO_MONTHLY_CREDITS) cfg.budget.monthlyCredits = Number(process.env.ATALHO_MONTHLY_CREDITS);
  if (override) cfg = merge(cfg, override);
  validate(cfg);
  return cfg;
}

export function loadSecrets(): Secrets {
  return {
    serpapiKey: process.env.SERPAPI_KEY || null, searchapiKey: process.env.SEARCHAPI_KEY || null,
    travelpayoutsToken: process.env.TRAVELPAYOUTS_TOKEN || null, omkarKey: process.env.OMKAR_API_KEY || null,
  };
}

export function validate(cfg: Config): void {
  const credits = cfg.budget.monthlyCredits;
  if (!Number.isFinite(credits) || credits < 0) {
    throw new Error(`budget.monthlyCredits must be a number ≥ 0 (0 pauses all searches) (got ${JSON.stringify(process.env.ATALHO_MONTHLY_CREDITS ?? credits)}); set ATALHO_MONTHLY_CREDITS to your SerpApi plan's monthly searches`);
  }
  const b = cfg.budget.buckets;
  const sum = b.reduce((s, x) => s + x.initialShare, 0);
  if (Math.abs(sum - 1) > 1e-6) throw new Error(`budget.buckets initialShare must sum to 1 (got ${sum})`);
  for (const x of b) {
    if (x.floor > x.initialShare || x.ceiling < x.initialShare) throw new Error(`bucket ${x.id}: initialShare must lie within [floor, ceiling]`);
  }
  if (b.reduce((s, x) => s + x.floor, 0) > 1) throw new Error('bucket floors sum to more than 1');
  if (b.reduce((s, x) => s + x.ceiling, 0) < 1) throw new Error('bucket ceilings sum to less than 1');
  if (cfg.budget.recoveryShare < 0 || cfg.budget.recoveryShare > 0.5) throw new Error('budget.recoveryShare must be within [0, 0.5]');
}

/** Airports whose international service hasn't been checked yet. Logged at startup. */
export function unverifiedAirports(cfg: Config): string[] {
  return cfg.brAirports.filter((a) => a.enabled && a.tier !== 'other' && !a.serviceVerifiedOn).map((a) => a.code);
}
