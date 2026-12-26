import { useState } from 'react';
import { nightsBetween } from '../shared/dates';
import type { CompareResponse, FareRow, TripType, WindowMonths } from '../shared/types';
import { api } from './client';
import { byDestination, filterFares, flightOrigins, isDeal, NO_FILTER, usualOf, type FareListFilter, type FareSort } from './fares';
import { ago, brl, dur, flightsLink } from './format';
import { city, count, country, range, t, tx } from './i18n';
import { Chevron, Saving, Was } from './ui';

const PAGE = 30;

const flight = (f: FareRow) => [
  f.separateTickets ? t('Separate tickets') : f.stops === 0 ? t('Direct') : f.stops != null ? count(f.stops, '{n} stop', '{n} stops') : null,
  f.durationMin ? dur(f.durationMin) : null,
].filter(Boolean).join(' · ') || '—';

interface Context { trip: TripType; region: string; minPctBelow: number; airports: string[] | 'any'; window: WindowMonths; compare: boolean }

type Lookup = { kind: 'loading' } | { kind: 'done'; answer: CompareResponse };

/** What Skyscanner asks for one trip, and who sells it. */
function Skyscanner({ from, lookup }: { from: string; lookup: Lookup }) {
  if (lookup.kind === 'loading') return <div className="line-compare" role="status">{t('Asking Skyscanner about {x}… this can take half a minute.', { x: from })}</div>;
  const a = lookup.answer;
  if (a.state === 'unavailable') return <div className="line-compare" role="status">{tx(a.message)}</div>;
  return (
    <div className="line-compare" role="status">
      <strong>{t('Skyscanner from {x}', { x: from })}: {brl(a.price)}</strong>
      <span>{[a.airlines.join(', '), a.stops === 0 ? t('direct') : a.stops != null ? count(a.stops, '{n} stop out', '{n} stops out') : null, t('checked {x}', { x: ago(a.fetchedAt) })].filter(Boolean).join(' · ')}</span>
      {a.sellers.map((s) => <a key={s.link} href={s.link} target="_blank" rel="noreferrer">{s.name} {brl(s.price)} ↗</a>)}
    </div>
  );
}

function Price({ f }: { f: FareRow }) {
  return (
    <span className="fare-price">
      <Was price={f.price} baseline={f.baseline} usual={usualOf(f.usualSource)} />
      <span className="price">{brl(f.price)}</span>
    </span>
  );
}

function Versus({ f, minPctBelow }: { f: FareRow } & Pick<Context, 'minPctBelow'>) {
  const deal = isDeal(f, minPctBelow);
  return <span className="fare-vs"><Saving price={f.price} baseline={f.baseline} usual={usualOf(f.usualSource)} red={f.pctBelow >= minPctBelow} />{deal && <span className="sr-only">{t(', a deal')}</span>}</span>;
}

/** One fare inside an open destination, with its own ways to check it. */
function FareLine({ f, city: name, minPctBelow, airports, window: months, compare }: { f: FareRow; city: string } & Context) {
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'checking' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const origins = flightOrigins(f, airports);
  const dates = range(f.departDate, f.returnDate);
  const [lookups, setLookups] = useState<Record<string, Lookup>>({});

  const ask = async (from: string) => {
    if (!f.returnDate) return;
    setLookups((l) => ({ ...l, [from]: { kind: 'loading' } }));
    const answer: CompareResponse = await api.compare({ from, to: f.code, departDate: f.departDate, returnDate: f.returnDate })
      .catch((e) => ({ state: 'unavailable', message: (e as Error).message }));
    setLookups((l) => ({ ...l, [from]: { kind: 'done', answer } }));
  };

  const check = async () => {
    setState({ kind: 'checking' });
    try {
      const r = await api.checkFare(f.code, f.from ? [f.from] : airports, months, f, undefined, f.tripType);
      if (r.state === 'deal') location.hash = `#/deal/${r.dealId}`;
      else setState({ kind: 'error', message: r.message });
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
    }
  };

  return (
    <li className="line">
      <span className="line-from">
        <strong>{f.from ?? f.origins.join(' / ')}</strong>
        {!f.from && <small>{t("One of these; our scan didn't say which")}</small>}
      </span>
      <span className="line-when">{dates}<small>{[f.returnDate && count(nightsBetween(f.departDate, f.returnDate), '{n} night', '{n} nights'), flight(f)].filter(Boolean).join(' · ')}</small></span>
      <span className="line-seen">{f.dealId ? t('checked {x}', { x: ago(f.seenAt) }) : f.cached ? t('Aviasales cache, up to 2 days old: confirm it') : t('seen {x}', { x: ago(f.seenAt) })}<small>{t(f.dealId ? 'total' : f.tripType === 'one_way' ? 'one-way' : 'round trip')}</small></span>
      <span className="line-actions">
        {f.dealId
          ? <a className="line-check" href={`#/deal/${f.dealId}`}>{t('Open checked trip')}</a>
          : <button className="line-check" onClick={check} disabled={state.kind === 'checking'} aria-busy={state.kind === 'checking'}>{t(state.kind === 'checking' ? 'Checking…' : 'Check full price')}</button>}
        {f.link && <a className="line-link" href={f.link} target="_blank" rel="noreferrer">Aviasales ↗</a>}
        {origins.map((from) => (
          <a key={from} className="line-link" target="_blank" rel="noreferrer" aria-label={t('Check {city} from {x}, {dates}, on Google Flights', { city: city(name), x: from, dates })}
            href={flightsLink({ from, to: f.code, departDate: f.departDate, returnDate: f.returnDate })}>{origins.length > 1 ? t('Google Flights from {x}', { x: from }) : 'Google Flights'} ↗</a>
        ))}
        {compare && f.returnDate && origins.map((from) => (
          <button key={from} className="linkbtn" disabled={lookups[from]?.kind === 'loading'} onClick={() => ask(from)}>{t('Compare on Skyscanner')}{origins.length > 1 ? ` · ${from}` : ''}</button>
        ))}
      </span>
      <Versus f={f} minPctBelow={minPctBelow} />
      <Price f={f} />
      {state.kind === 'error' && <div className="notice notice-error line-error" role="alert">{tx(state.message)}</div>}
      {Object.entries(lookups).map(([from, lookup]) => <Skyscanner key={from} from={from} lookup={lookup} />)}
    </li>
  );
}

/** Every fare for the chosen region, one row per destination, with its own search, filters and order. */
export function FareList({ fares, ...ctx }: { fares: FareRow[] } & Context) {
  const { minPctBelow } = ctx;
  const [filter, setFilter] = useState<FareListFilter>(NO_FILTER);
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [toolsOpen, setToolsOpen] = useState(false);
  const set = (p: Partial<FareListFilter>) => { setFilter({ ...filter, ...p }); setShown(PAGE); };
  const toggle = (code: string) => { const next = new Set(open); if (!next.delete(code)) next.add(code); setOpen(next); };
  const countries = [...new Set(fares.map((f) => f.country).filter(Boolean))].sort((a, b) => country(a).localeCompare(country(b)));
  // A country that is no longer in the list (other airports or dates) stops filtering.
  const active = countries.includes(filter.country) ? filter : { ...filter, country: '' };
  const groups = byDestination(filterFares(fares, active, minPctBelow));

  return (
    <>
      {/* Phones keep the search and filters folded away until asked for. */}
      <button className="linkbtn tools-toggle" aria-expanded={toolsOpen} onClick={() => setToolsOpen(!toolsOpen)}>{t(toolsOpen ? 'Hide search and filters' : 'Search, sort, filter')}</button>
      <div className="tools" data-open={toolsOpen}>
        <label className="tool tool-search">{t('Destination')}
          <input type="search" placeholder={t('Search city, country or code')} value={filter.search} onChange={(e) => set({ search: e.target.value })} />
        </label>
        <label className="tool tool-half">{t('Country')}
          <select value={active.country} onChange={(e) => set({ country: e.target.value })}>
            <option value="">{t('All countries')}</option>
            {countries.map((c) => <option key={c} value={c}>{country(c)}</option>)}
          </select>
        </label>
        <label className="tool tool-half">{t('Sort by')}
          <select value={filter.sort} onChange={(e) => set({ sort: e.target.value as FareSort })}>
            <option value="price">{t('Lowest price')}</option>
            <option value="discount">{t('Biggest discount')}</option>
          </select>
        </label>
        <label className="tool tool-half">{t('Max price (R$)')}
          <input type="number" inputMode="numeric" min="0" step="100" placeholder={t('Any')} value={filter.maxPrice ?? ''}
            onChange={(e) => set({ maxPrice: e.target.value === '' ? null : Number(e.target.value) })} />
        </label>
        <div className="toggles">
          <button className="toggle" aria-pressed={filter.dealsOnly} onClick={() => set({ dealsOnly: !filter.dealsOnly })}>{t('Deals only')}</button>
          <button className="toggle" aria-pressed={filter.directOnly} onClick={() => set({ directOnly: !filter.directOnly })}>{t('Direct only')}</button>
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="fare-none" role="status">
          <span>{filter.dealsOnly ? t('No fare here is {pct}% or more below usual right now.', { pct: Math.round(minPctBelow * 100) }) : t('No fares match these filters.')}</span>
          <button className="btn btn-secondary" onClick={() => set({ ...NO_FILTER, sort: filter.sort })}>{t('Clear list filters')}</button>
        </div>
      ) : (
        <div className="fares">
          <div className="fare fare-head" aria-hidden>
            <span>{t('Destination')}</span><span>{t('Dates')}</span><span>{t('From')}</span><span>{t('Flight')}</span><span>{t('You save')}</span><span className="fare-price">{t(ctx.trip === 'one_way' ? 'One way' : 'Round trip')}</span><span />
          </div>
          <ul>
            {groups.slice(0, shown).map(({ code, fares: inGroup }) => {
              // The row shows the best fare under the chosen order.
              const f = inGroup[0];
              const expanded = open.has(code);
              return (
                <li key={code} data-open={expanded}>
                  <button className="fare" onClick={() => toggle(code)} aria-expanded={expanded} aria-controls={`fares-${code}`}>
                    <span className="fare-dest"><strong>{city(f.city)}</strong><span>{[country(f.country), code, inGroup.length > 1 && count(inGroup.length, '{n} fare', '{n} fares')].filter(Boolean).join(' · ')}</span></span>
                    <span className="fare-dates">{range(f.departDate, f.returnDate)}{f.returnDate && <small>{count(nightsBetween(f.departDate, f.returnDate), '{n} night', '{n} nights')}</small>}</span>
                    <span className="fare-from">{f.from ?? f.origins.join('/')}</span>
                    <span className="fare-flight">{flight(f)}</span>
                    <Versus f={f} minPctBelow={minPctBelow} />
                    <span className="fare-price">
                      <Was price={f.price} baseline={f.baseline} usual={usualOf(f.usualSource)} />
                      <span className="price">{brl(f.price)}</span>
                      {(f.dealId || f.cached) && <small>{t(f.dealId ? 'checked' : 'to confirm')}</small>}
                    </span>
                    <span className="fare-go"><Chevron up={expanded} /></span>
                  </button>
                  {expanded && (
                    <div className="lines" id={`fares-${code}`}>
                      <ul aria-label={t('Fares to {city}', { city: city(f.city) })}>
                        {inGroup.map((x) => <FareLine key={x.key} f={x} city={f.city} {...ctx} />)}
                      </ul>
                      <p className="lines-note">{t("Google Flights is free to open and shows today's price, which may differ. “Check full price” compares routes here and uses a few of this month's searches. Prices don't include bags.")}</p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {groups.length > shown && <button className="btn btn-secondary fare-more" onClick={() => setShown(shown + PAGE)}>{t('Show {n} more', { n: Math.min(PAGE, groups.length - shown) })}</button>}
        </div>
      )}
    </>
  );
}
