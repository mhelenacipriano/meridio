import { loadConfig, type Config } from '../src/server/config/load';
import { Discovery } from '../src/server/discovery';
import { MockProvider, type MockOptions } from '../src/server/providers/mock';
import type { FlightProvider } from '../src/server/providers/types';
import type { Segment } from '../src/server/providers/types';
import { Store } from '../src/server/store/db';

export function testConfig(override: unknown = {}): Config {
  return loadConfig('/nonexistent/atalho.config.json', override);
}

/** A clock tests can move forward. */
export function fakeClock(start = '2026-12-11T12:00:00.000Z') {
  let t = Date.parse(start);
  const clock = () => new Date(t).toISOString();
  clock.advanceHours = (h: number) => { t += h * 3600e3; };
  return clock;
}

export function makeDiscovery(opts: { cfg?: Config; providers?: FlightProvider[]; mock?: MockOptions; clock?: ReturnType<typeof fakeClock> } = {}) {
  const clock = opts.clock ?? fakeClock();
  const cfg = opts.cfg ?? testConfig();
  const providers = opts.providers ?? [new MockProvider({ today: clock().slice(0, 10), ...opts.mock })];
  cfg.providers.order = { explore: providers.map((p) => p.id), deals: providers.map((p) => p.id), flights: providers.map((p) => p.id) };
  const store = new Store(':memory:');
  return { d: new Discovery(cfg, store, providers, clock), store, cfg, clock, providers };
}

export function seg(from: string, to: string, depart: string, arrive: string, carrier = 'TP', name = 'TAP'): Segment {
  const dur = (Date.parse(arrive.replace(' ', 'T') + 'Z') - Date.parse(depart.replace(' ', 'T') + 'Z')) / 6e4;
  return { from, to, fromName: from, toName: to, depart, arrive, carrier, carrierName: name, flightNumber: `${carrier} 1`, durationMin: dur };
}
