// Fill a database with a week of simulated discovery using the offline mock
// provider, so the UI has history, gaps, promotions and reallocations to show.
//   ATALHO_DB=demo.db npx tsx scripts/seed-demo.ts [days]
import { loadConfig } from '../src/server/config/load';
import { Discovery } from '../src/server/discovery';
import { MockProvider } from '../src/server/providers/mock';
import { Store } from '../src/server/store/db';

const days = Number(process.argv[2] ?? 7);
const cfg = loadConfig();
cfg.providers.order = { explore: ['mock'], deals: ['mock'], flights: ['mock'] };
const today = new Date().toISOString().slice(0, 10);
const providers = [
  new MockProvider({ today, emptyFor: ['BSB', 'SSA', 'POA'].map((origin) => ({ origin, region: 'africa' as const })) }),
  new MockProvider({ id: 'mock-b', today }),
];
let t = Date.now() - days * 864e5;
const d = new Discovery(cfg, new Store(process.env.ATALHO_DB ?? 'atalho.db'), providers, () => new Date(t).toISOString());
for (let i = 0; i < days * 2; i++) {
  const s = await d.runCycle();
  console.log(`${s.at.slice(0, 16)}  stage1 ${s.stage1.queries}q  promoted ${s.stage2.promoted}  deals ${s.deals.total} (${s.deals.exceptional} exceptional)  gateways+ ${s.gatewaysPromoted.join(',') || '-'}  gaps ${s.gaps.decisions}/${s.gaps.actions}`);
  t += 12.5 * 3600e3;
}
