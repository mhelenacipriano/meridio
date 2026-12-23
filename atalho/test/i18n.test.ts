import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareStrategies, recommendation, type CompareContext } from '../src/server/costing/compare';
import { city, country, range, setLang, t, tx } from '../src/web/i18n';
import { PT } from '../src/web/pt';
import { seg, testConfig } from './helpers';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
const source = files('src/web').filter((f) => !f.endsWith('pt.ts')).map((f) => readFileSync(f, 'utf8')).join('\n');

/** Every English string handed to t() or count(), wherever it sits in the call. */
function keys(): string[] {
  const out: string[] = [];
  const literal = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;
  for (const call of source.matchAll(/(?<![\w.])(t|count)\(/g)) {
    let depth = 1;
    let i = call.index + call[0].length;
    const start = i;
    for (; i < source.length && depth; i++) depth += source[i] === '(' ? 1 : source[i] === ')' ? -1 : 0;
    // only the first argument (both forms, for count) holds text to translate
    let args = source.slice(start, i - 1);
    args = args.split(/, \{ /)[0];
    for (const m of args.matchAll(literal)) {
      const s = (m[1] ?? m[2]).replace(/\\'/g, "'");
      const before = args.slice(0, m.index).trimEnd();
      if (!/(===|!==|\[|\.join\()$/.test(before) && s.length > 1) out.push(s);
    }
  }
  return out;
}

describe('Portuguese', () => {
  beforeAll(() => setLang('pt'));
  afterAll(() => setLang('en'));

  it('has a translation for every string the screens ask for', () => {
    expect(keys().length).toBeGreaterThan(200);
    expect(keys().filter((k) => !(k in PT))).toEqual([]);
  });

  it('keeps the same {marks} in each translation', () => {
    const marks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    expect(Object.entries(PT).filter(([en, pt]) => marks(en) !== marks(pt))).toEqual([]);
  });

  it('fills marks, and formats names and dates', () => {
    expect(t('from {x}', { x: 'GRU' })).toBe('saindo de GRU');
    expect(city('Lisbon')).toBe('Lisboa');
    expect(country('United Kingdom')).toBe('Reino Unido');
    expect(range('2027-02-28', '2027-03-05')).toBe('28 fev–5 mar 2027');
  });

  it('translates the whole recommendation, not only its title', () => {
    expect(tx('One ticket via Bogotá. Cheapest overall once time and risk are counted.')).toBe('Um bilhete via Bogotá. A mais barata quando se contam tempo e risco.');
    expect(tx('Position, then via Lisbon. Save R$ 900.')).toBe('Reposicionamento, depois via Lisboa. Economize R$ 900.');
  });

  it('translates every sentence of a compared trip', () => {
    const cfg = testConfig();
    const COUNTRY: Record<string, string> = { GRU: 'BR', REC: 'BR', SSA: 'BR', LIS: 'PT', ORY: 'FR', CDG: 'FR', IST: 'TR' };
    const ctx: CompareContext = {
      passengers: 2, checkedBags: 1, valueOfTimePerHour: 0, roundTrip: true, countryOf: (c) => COUNTRY[c] ?? null,
      cityOf: (c) => ({ LIS: 'Lisbon', ORY: 'Paris', IST: 'Istanbul', SSA: 'Salvador', REC: 'Recife', GRU: 'São Paulo' }[c] ?? c),
      riskTolerance: 'medium', includeSeparateTickets: true,
    };
    const ticket = (price: number, ...segments: ReturnType<typeof seg>[]) => ({ price, provider: 'mock', source: 'google_flights', segments });
    const results = compareStrategies(cfg, ctx, [
      { kind: 'conventional', tickets: [ticket(9000, seg('REC', 'GRU', '2027-04-10 08:00', '2027-04-10 11:00', 'G3', 'Gol'), seg('GRU', 'IST', '2027-04-10 18:00', '2027-04-11 12:00', 'TK', 'Turkish'))] },
      { kind: 'gateway_onward', tickets: [
        ticket(3000, seg('REC', 'LIS', '2027-04-10 16:00', '2027-04-11 03:00', 'TP', 'TAP')),
        ticket(900, seg('LIS', 'ORY', '2027-04-11 09:00', '2027-04-11 12:00', 'FR', 'Ryanair'), seg('CDG', 'IST', '2027-04-11 18:00', '2027-04-11 23:00', 'AF', 'Air France')),
      ] },
      { kind: 'positioning', tickets: [
        ticket(500, seg('REC', 'SSA', '2027-04-10 03:00', '2027-04-10 04:30', 'AD', 'Azul')),
        ticket(3500, seg('SSA', 'IST', '2027-04-11 14:00', '2027-04-12 10:00', 'G3', 'Gol')),
      ] },
    ]);
    const texts = [recommendation(results)!, ...results.flatMap((r) => [
      r.title,
      ...r.costs.flatMap((c) => [c.label, c.note]),
      ...r.connections.map((c) => c.note),
      ...r.risks.flatMap((x) => [x.title, x.detail]),
    ])];
    // Ticket prices and airport codes read the same in both languages.
    const same = /^([\w ]+ R\$\s[\d.]+( \+ [\w ]+ R\$\s[\d.]+)*|\w{3} → \w{3}(, \w{3} → \w{3})*|(1 night, \w{3}(, )?)+)$/;
    expect(texts.filter((x) => !same.test(x) && tx(x) === x)).toEqual([]);
    const english = /\b(the|you|and|for|ticket|change|airport|same|risk|Save)\b/;
    expect(texts.map(tx).filter((x) => english.test(x))).toEqual([]);
  });
});
