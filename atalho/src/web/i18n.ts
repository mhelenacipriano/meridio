// English and Portuguese. English is written where it is used, and is the key into PT.
// Sentences the server writes (and stores with checked trips) are translated here too.

import { useSyncExternalStore } from 'react';
import { countryIso } from '../shared/countries';
import { dateRange } from '../shared/dates';
import { PT } from './pt';

export type Lang = 'en' | 'pt';
const KEY = 'meridio.lang';

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'pt') return saved;
    return navigator.language.toLowerCase().startsWith('pt') ? 'pt' : 'en';
  } catch {
    return 'en'; // no browser storage (tests, private windows)
  }
}

let lang: Lang = initial();
const listeners = new Set<() => void>();

export const getLang = () => lang;
export const locale = () => (lang === 'pt' ? 'pt-BR' : 'en-GB');

function applyToPage() {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang === 'pt' ? 'pt-BR' : 'en';
  document.title = t('Meridio · Deals from Brazil');
}

export function setLang(next: Lang) {
  lang = next;
  try { localStorage.setItem(KEY, next); } catch { /* kept for this visit only */ }
  applyToPage();
  listeners.forEach((f) => f());
}

/** Re-renders the caller when the language changes. */
export const useLang = () => useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, getLang);

export function t(en: string, vars?: Record<string, string | number>): string {
  const s = lang === 'pt' ? PT[en] ?? en : en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** `one` or `many`, with {n} filled in. */
export const count = (n: number, one: string, many: string) => t(n === 1 ? one : many, { n });

/** Only names that differ in Portuguese. */
const CITIES: Record<string, string> = {
  'Addis Ababa': 'Adis Abeba', Amsterdam: 'Amsterdã', Asuncion: 'Assunção', Asunción: 'Assunção', Athens: 'Atenas',
  Beijing: 'Pequim', Belgrade: 'Belgrado', Berlin: 'Berlim', Bologna: 'Bolonha', Brussels: 'Bruxelas', Budapest: 'Budapeste',
  'Cape Town': 'Cidade do Cabo', Copenhagen: 'Copenhague', Cordoba: 'Córdoba', 'Dar Es Salaam': 'Dar es Salaam', 'Easter Island': 'Ilha de Páscoa',
  Edinburgh: 'Edimburgo', Florence: 'Florença', Geneva: 'Genebra', Gothenburg: 'Gotemburgo', 'Guatemala City': 'Cidade da Guatemala',
  Hamburg: 'Hamburgo', Hanoi: 'Hanói', Helsinki: 'Helsinque', 'Ho Chi Minh City': 'Cidade de Ho Chi Minh', Istanbul: 'Istambul', Jakarta: 'Jacarta',
  Johannesburg: 'Joanesburgo', Kraków: 'Cracóvia', Lisbon: 'Lisboa', London: 'Londres', Marrakech: 'Marraquexe', Marseille: 'Marselha',
  'Mexico City': 'Cidade do México', Mikonos: 'Míconos', Mykonos: 'Míconos', Milan: 'Milão', Montevideo: 'Montevidéu', Moscow: 'Moscou', Munich: 'Munique',
  Nairobi: 'Nairóbi', Naples: 'Nápoles', 'New Delhi': 'Nova Délhi', 'New York': 'Nova York', 'Panama City': 'Cidade do Panamá', Prague: 'Praga',
  'Saint Petersburg': 'São Petersburgo', Salzburg: 'Salzburgo', 'San Francisco': 'São Francisco', 'Santo Domingo': 'São Domingos', Seoul: 'Seul',
  Seville: 'Sevilha', Shanghai: 'Xangai', Singapore: 'Singapura', Stockholm: 'Estocolmo', 'Tel Aviv Yafo': 'Tel Aviv', Thessaloniki: 'Tessalônica',
  Thira: 'Santorini', Tokyo: 'Tóquio', Tunis: 'Túnis', Venice: 'Veneza', Vienna: 'Viena', Warsaw: 'Varsóvia', Zurich: 'Zurique', Zürich: 'Zurique',
  Brazil: 'Brasil',
};
export const city = (name: string) => (lang === 'pt' ? CITIES[name] ?? name : name);

let regionNames: Intl.DisplayNames | null = null;
export function country(name: string): string {
  if (lang !== 'pt') return name;
  const iso = countryIso(name);
  if (!iso) return name;
  if (iso === 'HK') return 'Hong Kong';
  regionNames ??= new Intl.DisplayNames(['pt-BR'], { type: 'region' });
  return regionNames.of(iso) ?? name;
}

const MONTHS: Record<string, string> = { Jan: 'jan', Feb: 'fev', Mar: 'mar', Apr: 'abr', May: 'mai', Jun: 'jun', Jul: 'jul', Aug: 'ago', Sep: 'set', Oct: 'out', Nov: 'nov', Dec: 'dez' };
export function range(a: string, b?: string | null): string {
  const s = dateRange(a, b);
  return lang === 'pt' ? s.replace(/[A-Z][a-z]{2}/g, (m) => MONTHS[m] ?? m) : s;
}

// --- Sentences written by the server ---

type Rule = [RegExp, (...m: string[]) => string];

const cities = (list: string) => list.split(', ').map(city).join(', ');

const RULES: Rule[] = [
  // the recommendation (a title followed by why) goes first: a title pattern would swallow it
  [/^(.+)\. Cheapest overall once time and risk are counted\.$/, (title) => `${tx(title)}. A mais barata quando se contam tempo e risco.`],
  [/^(.+)\. Save (R\$\s[\d.]+) for (.+) more travel\.$/, (title, amount, d) => `${tx(title)}. Economize ${amount} por ${d} a mais de viagem.`],
  [/^(.+)\. Save (R\$\s[\d.]+) and (.+) less travel\.$/, (title, amount, d) => `${tx(title)}. Economize ${amount} e ${d} de viagem.`],
  [/^(.+)\. Save (R\$\s[\d.]+)\.$/, (title, amount) => `${tx(title)}. Economize ${amount}.`],
  // route titles
  [/^One ticket via (.+)$/, (via) => `Um bilhete via ${cities(via)}`],
  [/^(.+), then a separate ticket$/, (c) => `${city(c)}, depois um bilhete separado`],
  [/^Position, then via (.+)$/, (c) => `Reposicionamento, depois via ${city(c)}`],
  [/^(.+) to (.+) first$/, (a, b) => `Primeiro de ${city(a)} a ${city(b)}`],
  // cost notes
  [/^(\d+) tickets?$/, (n) => `${n} ${n === '1' ? 'bilhete' : 'bilhetes'}`],
  [/^1 night, \w{3}(, 1 night, \w{3})*$/, (all) => all],
  [/^(.+) 1×checked$/, (who) => `${who} 1×despachada`],
  // connections
  [/^(?:Change airports \((.+?)\)\. )?Collect bags, exit, re-check for ticket (\d+)\.(?: (.+) wait\.)?$/,
    (where, n, wait) => `${where ? `Troque de aeroporto (${where}). ` : ''}Retire as malas, saia e faça novo check-in para o bilhete ${n}.${wait ? ` ${wait} de espera.` : ''}`],
  [/^(?:Change airports \((.+?)\)\. )?Protected\. (?:Any checked bag goes through|Bags checked through)\.$/,
    (where) => `${where ? `Troque de aeroporto (${where}). ` : ''}Protegida. A mala despachada segue direto.`],
  // self-transfer risks
  [/^Miss ticket (\d+)( \(.+\))? and you buy a new fare\. The airlines on separate tickets won't rebook you\.$/,
    (n, who) => `Se perder o bilhete ${n}${who}, você compra outra passagem. Companhias de bilhetes separados não remarcam você.`],
  [/^Collect it at (.+) and check in again for the next ticket\.$/, (at) => `Retire em ${at} e despache de novo para o próximo bilhete.`],
  [/^(\w{3} → \w{3}(?:, \w{3} → \w{3})*)\. Transfer time and cost are included above\.$/, (list) => `${list}. Tempo e custo do traslado já estão incluídos acima.`],
  [/^same airport\. (?:Check terminals before booking)\.$/, () => 'mesmo aeroporto. Confira os terminais antes de reservar.'],
  [/^same airport\. (.+)\.$/, (list) => `mesmo aeroporto. ${list.split('; ').map((x) => x.replace(/^[Cc]heck terminals at (\w{3}) \(allow about (\d+) min if they differ\)$/, 'Confira os terminais em $1 (reserve uns $2 min se forem diferentes)')).join('; ')}.`],
  [/^(\d+h \d+m at \w{3}; this itinerary has .+)\.$/, (all) => `${all.split('. ').map((x) => x
    .replace(/^(.+) at (\w{3}); this itinerary has an overnight \((.+)\)$/, '$1 em $2; este roteiro tem um pernoite ($3)')
    .replace(/^(.+) at (\w{3}); this itinerary has (.+)$/, '$1 em $2; este roteiro tem $3')).join('. ')}.`],
  [/^Passport control happens at (.+), before you can re-check\. Queues count against your connection\.$/,
    (at) => `O controle de passaporte é em ${at}, antes do novo check-in. As filas contam no tempo de conexão.`],
  // fares and cards
  [/^(\d+) stops?$/, (n) => `${n} ${n === '1' ? 'parada' : 'paradas'}`],
  [/^Airport change (.+)$/, (x) => `Troca de aeroporto ${x}`],
  // alerts
  [/^(.+) from (R\$\s[\d.]+)$/, (c, price) => `${city(c)} a partir de ${price}`],
  [/^(-?\d+)% below typical · (.+?)( · separate tickets \(self-transfer\))?$/,
    (pct, path, sep) => `${pct}% abaixo do normal · ${path}${sep ? ' · bilhetes separados (conexão por conta própria)' : ''}`],
  // feed notices
  [/^(One-way|Round-trip) discovery is off; showing (one-way|round-trip) deals\.$/,
    (a, b) => `A busca de ${a === 'One-way' ? 'somente ida' : 'ida e volta'} está desligada; mostrando ofertas de ${b === 'one-way' ? 'somente ida' : 'ida e volta'}.`],
  [/^(Open-jaw|Multi-city) trips are quoted per deal \(open a deal to price one\)\. Showing round-trip deals\.$/,
    () => 'Viagens com vários trechos são cotadas por oferta (abra uma para ver o preço). Mostrando ida e volta.'],
  // status page
  [/^(.+) returns fares for this region$/, (p) => `${p} retorna tarifas para esta região`],
  [/^(\d+) other airports return fares$/, (n) => `${n} outros aeroportos retornam tarifas`],
  [/^(\d+) past fares from (\w{3})$/, (n, a) => `${n} tarifas anteriores de ${a}`],
  [/^Try (\S+)$/, (p) => `Tentar ${p}`],
  [/^Narrow search: (\w{3}) → (\w{3})$/, (a, b) => `Busca restrita: ${a} → ${b}`],
  [/^Paused to save credits; re-probe in (\d+) days$/, (d) => `Pausado para poupar créditos; nova tentativa em ${d} dias`],
  [/^(.+) \(waiting: recovery budget used up\)$/, (a) => `${tx(a)} (aguardando: orçamento de recuperação esgotado)`],
  [/^(.+) → (found fares|ok|partial|empty|error)$/, (a, r) => `${tx(a)} → ${tx(r)}`],
  [/^(higher|lower) yield: (\S+) vs (\S+) exceptional deals per 1k credits$/,
    (w, a, b) => `rendimento ${w === 'higher' ? 'maior' : 'menor'}: ${a} contra ${b} ofertas excepcionais por mil créditos`],
  [/^underspending: on pace to use (\S+) of its credits$/, (p) => `gasto abaixo do previsto: no ritmo de usar ${p} dos créditos`],
  [/^move limited to (\S+) per rebalance$/, (p) => `mudança limitada a ${p} por rebalanceamento`],
];

/** A sentence from the server, in the reader's language. Unknown text is shown as it came. */
export function tx(text: string): string {
  if (lang !== 'pt' || !text) return text;
  if (PT[text]) return PT[text];
  for (const [re, make] of RULES) {
    const m = text.match(re);
    if (m) return make(...m.slice(1).map((x) => x ?? ''));
  }
  // several reasons or findings in one line
  if (text.includes('; ')) return text.split('; ').map(tx).join('; ');
  return text;
}

applyToPage();
