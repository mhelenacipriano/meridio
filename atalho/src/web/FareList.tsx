import { useState } from 'react';
import { dateRange } from '../shared/dates';
import type { FareRow } from '../shared/types';
import { filterFares, isDeal, NO_FILTER, type FareListFilter, type FareSort } from './fares';
import { brl, dur } from './format';

const PAGE = 30;

const flight = (f: FareRow) => [
  f.separateTickets ? 'Separate tickets' : f.stops === 0 ? 'Direct' : f.stops != null ? `${f.stops} stop${f.stops > 1 ? 's' : ''}` : null,
  f.durationMin ? dur(f.durationMin) : null,
].filter(Boolean).join(' · ') || '—';

function compared(f: FareRow, region: string) {
  const n = Math.round(f.pctBelow * 100);
  const than = f.usualSource === 'region' ? ` ${region} average` : ' usual';
  return n > 0 ? `${n}% below${than}` : n < 0 ? `${-n}% above${than}` : `about${than}`;
}

/** Every fare for the chosen region, with its own search, filters and order. */
export function FareList({ fares, region, minPctBelow, onOpen }: { fares: FareRow[]; region: string; minPctBelow: number; onOpen: (f: FareRow) => void }) {
  const [filter, setFilter] = useState<FareListFilter>(NO_FILTER);
  const [shown, setShown] = useState(PAGE);
  const set = (p: Partial<FareListFilter>) => { setFilter({ ...filter, ...p }); setShown(PAGE); };
  const countries = [...new Set(fares.map((f) => f.country).filter(Boolean))].sort();
  // A country that is no longer in the list (other airports or dates) stops filtering.
  const active = countries.includes(filter.country) ? filter : { ...filter, country: '' };
  const list = filterFares(fares, active, minPctBelow);

  return (
    <>
      <div className="tools">
        <label className="tool tool-search">Destination
          <input type="search" placeholder="Search city, country or code" value={filter.search} onChange={(e) => set({ search: e.target.value })} />
        </label>
        <label className="tool tool-half">Country
          <select value={active.country} onChange={(e) => set({ country: e.target.value })}>
            <option value="">All countries</option>
            {countries.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="tool tool-half">Sort by
          <select value={filter.sort} onChange={(e) => set({ sort: e.target.value as FareSort })}>
            <option value="price">Lowest price</option>
            <option value="discount">Biggest discount</option>
          </select>
        </label>
        <label className="tool tool-price">Max price (R$)
          <input type="number" inputMode="numeric" min="0" step="100" placeholder="Any" value={filter.maxPrice ?? ''}
            onChange={(e) => set({ maxPrice: e.target.value === '' ? null : Number(e.target.value) })} />
        </label>
        <div className="toggles">
          <button className="toggle" aria-pressed={filter.dealsOnly} onClick={() => set({ dealsOnly: !filter.dealsOnly })}>Deals only</button>
          <button className="toggle" aria-pressed={filter.directOnly} onClick={() => set({ directOnly: !filter.directOnly })}>Direct only</button>
        </div>
      </div>

      {list.length === 0 ? (
        <div className="fare-none" role="status">
          <span>{filter.dealsOnly ? `No fare here is ${Math.round(minPctBelow * 100)}% or more below usual right now.` : 'No fares match these filters.'}</span>
          <button className="btn btn-secondary" onClick={() => set({ ...NO_FILTER, sort: filter.sort })}>Clear list filters</button>
        </div>
      ) : (
        <div className="fares">
          <div className="fare fare-head" aria-hidden>
            <span>Destination</span><span>Dates</span><span>From</span><span>Flight</span><span>Compared with usual</span><span className="fare-price">Round trip</span><span />
          </div>
          <ul>
            {list.slice(0, shown).map((f) => {
              const deal = isDeal(f, minPctBelow);
              const inner = (
                <>
                  <span className="fare-dest"><strong>{f.city}</strong><span>{[f.country, f.code].filter(Boolean).join(' · ')}</span></span>
                  <span className="fare-dates">{dateRange(f.departDate, f.returnDate)}</span>
                  <span className="fare-from"><span className="fare-word">from </span>{f.from ?? f.origins.join('/')}</span>
                  <span className="fare-flight">{flight(f)}</span>
                  <span className="fare-vs"><span className={deal ? 'fare-deal' : ''}>{compared(f, region)}{deal ? ' · deal' : ''}</span></span>
                  <span className="fare-price">{brl(f.price)}{f.dealId && <small>total with bags</small>}</span>
                  <span className="fare-go">{f.dealId ? 'Open checked trip' : 'See fare'} <span aria-hidden>→</span></span>
                </>
              );
              return (
                <li key={f.key}>
                  {f.dealId
                    ? <a className="fare" href={`#/deal/${f.dealId}`}>{inner}</a>
                    : <button className="fare" onClick={() => onOpen(f)} aria-haspopup="dialog">{inner}</button>}
                </li>
              );
            })}
          </ul>
          {list.length > shown && <button className="btn btn-secondary fare-more" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more</button>}
        </div>
      )}
    </>
  );
}
