// CLI entry:
//   tsx src/server/main.ts discover   run one discovery cycle and print a summary
//   tsx src/server/main.ts serve      API on :8787 plus the scheduler
//
// Env: SERPAPI_KEY, SEARCHAPI_KEY (optional fallback), TRAVELPAYOUTS_TOKEN and
// OMKAR_API_KEY (optional extra sources), ATALHO_DB (default atalho.db),
//      ATALHO_PROVIDER=mock (offline data), ATALHO_CONFIG, ATALHO_MONTHLY_CREDITS,
//      HOST (default 127.0.0.1), ATALHO_API_TOKEN (required when HOST is not loopback),
//      PORT, ATALHO_ADMIN=1 (enables POST /api/discover), ATALHO_SCHEDULER=0 (disables the timer)

import { serve } from './api';
import { loadConfig, loadSecrets, unverifiedAirports } from './config/load';
import { Discovery } from './discovery';
import { MockProvider } from './providers/mock';
import { SearchApiProvider } from './providers/searchapi';
import { SerpApiProvider } from './providers/serpapi';
import { TravelpayoutsProvider } from './providers/travelpayouts';
import { SkyscannerCompare } from './compare/skyscanner';
import type { FlightProvider } from './providers/types';
import { Store } from './store/db';

function providers(cfg: ReturnType<typeof loadConfig>): FlightProvider[] {
  const s = loadSecrets();
  const common = { gl: cfg.locale.gl, hl: cfg.locale.hl, timeoutMs: cfg.providers.timeoutMs, creditsPerSearch: cfg.budget.creditsPerSearch };
  if (process.env.ATALHO_PROVIDER === 'mock' || (!s.serpapiKey && !s.searchapiKey)) {
    console.warn('[atalho] using the offline mock provider (set SERPAPI_KEY for live data)');
    cfg.providers.order = { explore: ['mock'], deals: ['mock'], flights: ['mock'] };
    // The first mock never answers BSB/SSA/POA → Africa (one explore group), so gap detection and fallback to mock-b can be seen.
    return [new MockProvider({ emptyFor: ['BSB', 'SSA', 'POA'].map((origin) => ({ origin, region: 'africa' as const })) }), new MockProvider({ id: 'mock-b' })];
  }
  const list: FlightProvider[] = [];
  if (s.serpapiKey) list.push(new SerpApiProvider({ apiKey: s.serpapiKey, ...common }));
  if (s.searchapiKey) list.push(new SearchApiProvider({ apiKey: s.searchapiKey, ...common }));
  if (s.travelpayoutsToken) list.push(new TravelpayoutsProvider({ token: s.travelpayoutsToken, market: cfg.locale.gl, timeoutMs: cfg.providers.timeoutMs }));
  return list;
}

async function main() {
  const cmd = process.argv[2] ?? 'serve';
  const cfg = loadConfig();
  const unverified = unverifiedAirports(cfg);
  if (unverified.length) console.warn(`[atalho] international service not yet verified for: ${unverified.join(', ')} (set serviceVerifiedOn in config)`);
  const store = new Store(process.env.ATALHO_DB ?? 'atalho.db');
  const list = providers(cfg);
  if (!list.some((x) => x.id.startsWith('mock'))) {
    const gone = store.purgeMockData();
    if (gone.searches || gone.observations) console.warn(`[atalho] live data: removed demo data (${gone.deals} deals, ${gone.observations} fares, ${gone.searches} searches and their credits)`);
  }
  console.log('[atalho] stored (last 7 days)', JSON.stringify(store.summary(new Date(Date.now() - 7 * 864e5).toISOString())));
  store.forgetFailedSearches();
  const d = new Discovery(cfg, store, list);
  const omkar = loadSecrets().omkarKey;
  if (omkar) {
    d.skyscanner = new SkyscannerCompare({ apiKey: omkar, ...cfg.skyscanner, currency: cfg.currency, market: cfg.locale.gl.toUpperCase(), locale: 'pt-BR' }, store, () => new Date().toISOString());
    console.log(`[atalho] Skyscanner comparison on: ${d.skyscanner.used()}/${cfg.skyscanner.monthlyCalls} lookups used this month`);
  }
  const restored = d.restoreFares();
  if (restored) console.log(`[atalho] restored ${restored} fares from cached answers (no searches used)`);
  const monthly = cfg.budget.monthlyCredits;
  if (monthly === 0) console.warn('[atalho] searches are PAUSED: ATALHO_MONTHLY_CREDITS is 0. Set it to your plan\'s monthly searches (e.g. 250) to start discovery.');
  else console.log(`[atalho] budget: ${monthly} searches a month via ${list.map((p) => p.id).join(', ')}`);

  if (cmd === 'discover') {
    console.log(JSON.stringify(await d.runCycle(), null, 2));
    return;
  }
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? '127.0.0.1';
  const token = process.env.ATALHO_API_TOKEN || null;
  // Reachable from outside this machine: refuse to run without a token, since
  // some endpoints spend API credits and others change preferences.
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !token) {
    throw new Error(`HOST=${host} exposes the API; set ATALHO_API_TOKEN (e.g. openssl rand -hex 32)`);
  }
  serve(d, port, { allowAdmin: process.env.ATALHO_ADMIN === '1', token }, host);
  console.log(`[atalho] API on http://${host}:${port}${token ? ' (token required)' : ''}`);
  if (process.env.ATALHO_SCHEDULER !== '0') {
    const tick = () => d.runCycle().then((s) => console.log('[atalho] cycle', JSON.stringify(s))).catch((e) => console.error('[atalho] cycle failed', e));
    tick();
    setInterval(tick, cfg.scheduler.intervalMinutes * 60e3);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
