import { useEffect, useMemo, useRef, useState } from 'react';
import { dateRange, nightsBetween, type TripLength } from '../../shared/dates';
import type { GatewayEntry, RegionId, TripType, WindowMonths } from '../../shared/types';
import { api, type Feed, type FeedQuery, type Meta } from '../client';
import { AirportPicker } from '../AirportPicker';
import { FareList } from '../FareList';
import { flightOrigins, isDeal, usualOf, type Usual } from '../fares';
import { ago, brl, clock, flightsLink } from '../format';
import { Saving, Was } from '../ui';

const winLabel = (w: number) => `${w} month${w > 1 ? 's' : ''}`;
const KEY = 'atalho.filters.v2';
const tripLabel = (t: TripType) => (t === 'one_way' ? 'one-way' : 'round-trip');

/** Trip lengths to choose from, in nights. */
const LENGTHS: { id: string; label: string; nights: TripLength }[] = [
  { id: 'any', label: 'Any', nights: {} },
  { id: 'short', label: 'Up to 6', nights: { max: 6 } },
  { id: 'week', label: '7–10', nights: { min: 7, max: 10 } },
  { id: 'fortnight', label: '11–15', nights: { min: 11, max: 15 } },
  { id: 'long', label: '16+', nights: { min: 16 } },
];
const lengthId = (n?: TripLength) => LENGTHS.find((l) => l.nights.min === n?.min && l.nights.max === n?.max)?.id ?? 'any';

function Seg<T extends string | number>({ label, value, options, onChange, hint }: { label: string; value: T; options: { id: T; label: string; name?: string }[]; onChange: (v: T) => void; hint?: string }) {
  const id = `seg-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="fgroup">
      <span className="filter-label" id={id}>{label}</span>
      <div className="seg" role="radiogroup" aria-labelledby={id}>
        {options.map((o) => (
          <label key={String(o.id)} className="seg-opt"><input type="radio" name={id} aria-label={o.name} checked={o.id === value} onChange={() => onChange(o.id)} />{o.label}</label>
        ))}
      </div>
      {hint && <span className="filter-hint">{hint}</span>}
    </div>
  );
}

/** A fare seen in broad discovery that hasn't been checked in detail yet. */
function FareSheet({ g, usual, deal, airports, window: months, nights, onClose }: { g: GatewayEntry | null; usual: Usual; deal: boolean; airports: string[] | 'any'; window: WindowMonths; nights?: TripLength; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'checking' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (g && !el.open) { setState({ kind: 'idle' }); el.showModal(); }
    if (!g && el.open) el.close();
  }, [g]);

  const check = async () => {
    if (!g) return;
    setState({ kind: 'checking' });
    try {
      const r = await api.checkFare(g.code, airports, months, undefined, nights);
      if (r.state === 'deal') { ref.current?.close(); location.hash = `#/deal/${r.dealId}`; }
      else setState({ kind: 'error', message: r.message });
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
    }
  };

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="sheet-title" onClose={onClose}
      onClick={(e) => { if (e.target === ref.current && state.kind !== 'checking') ref.current.close(); }}>
      {g && (
        <div className="sheet-body">
          <div className="sheet-top">
            <div>
              <h2 id="sheet-title" className="sheet-title">{g.city}</h2>
              <p className="sheet-sub">{g.code} · from {g.from ?? g.origins.join(' or ')}</p>
            </div>
            <button className="sheet-x" aria-label="Close" onClick={() => ref.current?.close()} disabled={state.kind === 'checking'}>×</button>
          </div>
          <div className="sheet-price">
            <Was price={g.price} baseline={g.baseline} usual={usual} />
            <span className="price">{brl(g.price)}</span>
            <Saving price={g.price} baseline={g.baseline} usual={usual} deal={deal} />
          </div>
          <dl className="sheet-facts">
            <div><dt>Dates</dt><dd>{dateRange(g.departDate, g.returnDate)}</dd></div>
            {g.returnDate && <div><dt>Nights</dt><dd>{nightsBetween(g.departDate, g.returnDate)}</dd></div>}
            <div><dt>Trip</dt><dd>{g.tripType === 'one_way' ? 'One way' : 'Round trip'}</dd></div>
          </dl>
          {!g.from && <p className="sheet-note">Our scan asked about {g.origins.join(', ')} together and wasn't told which one this fare leaves from. Checking the full price finds out.</p>}
          {g.cached && <p className="sheet-note">This price comes from searches people made on Aviasales in the last couple of days. Confirm it before counting on it. {g.link && <a href={g.link} target="_blank" rel="noreferrer">Open on Aviasales ↗</a>}</p>}
          <p className="sheet-note">
            This is the lowest fare our broad scan saw in the last 7 days. We haven't checked the full trip yet: exact times,
            connections, or whether a separate-ticket route is cheaper.
          </p>
          {state.kind === 'error' && <div className="notice notice-error" role="alert">{state.message}</div>}
          {g.dealId && g.dealPrice != null && (
            <div className="sheet-checked">
              <strong>We've already checked a trip to {g.city}: {brl(g.dealPrice)} in total.</strong>
              <span>That price includes any transfers but no bags, and may be for different dates or a different airport.</span>
            </div>
          )}
          <div className="sheet-actions">
            {g.dealId
              ? <a className="btn btn-primary" href={`#/deal/${g.dealId}`} onClick={() => ref.current?.close()}>See the checked trip</a>
              : (
                <button className="btn btn-primary" onClick={check} disabled={state.kind === 'checking'} aria-busy={state.kind === 'checking'}>
                  {state.kind === 'checking' ? 'Checking live prices…' : 'Check full price & options'}
                </button>
              )}
            {flightOrigins(g, airports).map((from) => (
              <a key={from} className="btn btn-secondary" href={flightsLink({ from, to: g.code, departDate: g.departDate, returnDate: g.returnDate })} target="_blank" rel="noreferrer">
                {g.from ? 'Open in Google Flights' : `Google Flights from ${from}`} ↗
              </a>
            ))}
          </div>
          {!g.dealId && <span className="small">{state.kind === 'checking' ? 'This can take up to a minute.' : 'Checking uses a few searches from this month’s budget.'}</span>}
        </div>
      )}
    </dialog>
  );
}

interface Ranked { g: GatewayEntry; usual: Usual; deal: boolean }

const tripNote = (g: GatewayEntry) => [dateRange(g.departDate, g.returnDate).replace(/ \d{4}$/, ''), g.cached ? 'to confirm' : null].filter(Boolean).join(' · ');

function Cheapest({ list, title, newAirports, when, dealPct, onOpen, onWiden }: { list: Ranked[]; title: string; newAirports: boolean; when: string; dealPct: number; onOpen: (g: GatewayEntry) => void; onWiden: (() => void) | null }) {
  const isNew = (g: GatewayEntry) => (newAirports && g.monitored === 'unmonitored' ? ' · new' : '');
  const from = (g: GatewayEntry) => g.from ?? g.origins.join('/');
  const label = ({ g, usual }: Ranked) => `${g.city}, ${brl(g.price)} from ${g.from ?? g.origins.join(' or ')}, ${usual === 'own' ? 'usually' : 'average'} ${brl(g.baseline)}. See this fare`;
  const [lead, ...rest] = list;
  return (
    <section className="cheapest" aria-labelledby="cheapest-title">
      <div className="cheapest-head">
        <h2 id="cheapest-title" className="eyebrow">{title}</h2>
        <p className="cheapest-note">Cheapest seen for departures in the next {when}. Not all are deals: a deal is at least {dealPct}% below usual.</p>
      </div>
      {!lead && (
        <div className="quiet">
          <p>No fares seen yet for departures in the next {when}.</p>
          {onWiden && <button className="btn btn-secondary" onClick={onWiden}>Look 12 months ahead</button>}
        </div>
      )}
      {lead && (
        <div className="cheapest-grid">
          <button className="lead" onClick={() => onOpen(lead.g)} aria-haspopup="dialog" aria-label={label(lead)}>
            <span className="lead-top">
              <span className="lead-where">
                <span className="lead-city">{lead.g.city}</span>
                <span className="meta">{lead.g.code} · from {from(lead.g)} · {tripNote(lead.g)}{isNew(lead.g)}</span>
              </span>
              <span className="lead-price"><Was price={lead.g.price} baseline={lead.g.baseline} usual={lead.usual} /><span className="price">{brl(lead.g.price)}</span></span>
            </span>
            <span className="lead-foot">
              <span className="lead-saving">
                <Saving price={lead.g.price} baseline={lead.g.baseline} usual={lead.usual} deal={lead.deal} />
                {lead.usual === 'own' && lead.g.price < lead.g.baseline && <span className="meta">on the usual price</span>}
              </span>
              <span className="btn btn-primary" aria-hidden>See this fare</span>
            </span>
          </button>
          <ol className="ranked">
            {rest.map((r, i) => (
              <li key={r.g.code}>
                <button onClick={() => onOpen(r.g)} aria-haspopup="dialog" aria-label={label(r)}>
                  <span className="rank">{i + 2}</span>
                  <span className="ranked-where"><strong>{r.g.city}</strong><span className="meta">{from(r.g)} · {tripNote(r.g)}{isNew(r.g)}</span></span>
                  <Saving price={r.g.price} baseline={r.g.baseline} usual={r.usual} deal={r.deal} />
                  <span className="ranked-price"><Was price={r.g.price} baseline={r.g.baseline} usual={r.usual} /><span className="price">{brl(r.g.price)}</span></span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

export function FeedScreen() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [q, setQ] = useState<FeedQuery | null>(null);
  const [mine, setMine] = useState<string[]>([]);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sheet, setSheet] = useState<GatewayEntry | null>(null);
  const [retrying, setRetrying] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    Promise.all([api.meta(), api.prefs()]).then(([m, p]) => {
      setMeta(m);
      const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as FeedQuery | null;
      const initial = saved ?? { region: 'europe', airports: p.anyBrazilianAirport ? 'any' : p.homeAirports, window: p.windowMonths, trip: p.tripType, sep: p.includeSeparateTickets };
      initial.trip = m.tripType; // discovery only searches this one
      setMine(initial.airports === 'any' ? (p.homeAirports.length ? p.homeAirports : ['GRU']) : initial.airports);
      setQ(initial);
    }).catch((e) => setError(String(e.message ?? e)));
  }, []);

  useEffect(() => {
    if (!q) return;
    localStorage.setItem(KEY, JSON.stringify(q));
    const n = ++seq.current;
    setLoading(true);
    api.feed(q).then((f) => { if (n === seq.current) { setFeed(f); setError(null); } })
      .catch((e) => n === seq.current && setError(String(e.message ?? e)))
      .finally(() => n === seq.current && setLoading(false));
    const t = setTimeout(() => api.savePrefs({
      homeAirports: q.airports === 'any' ? undefined : q.airports, anyBrazilianAirport: q.airports === 'any',
      windowMonths: q.window, tripType: q.trip, includeSeparateTickets: q.sep,
    }).catch(() => {}), 600);
    return () => clearTimeout(t);
  }, [q]);

  const regionName = useMemo(() => meta?.regions.find((r) => r.id === q?.region)?.name ?? '', [meta, q]);
  if (error && !feed) return <div className="section"><div className="quiet"><h2>Can't reach Meridio right now</h2><p>{error}</p></div></div>;
  if (!meta || !q) return <Loading />;
  const current = !!feed && feed.region === q.region;

  const set = (p: Partial<FeedQuery>) => setQ({ ...q, ...p });
  const any = q.airports === 'any';
  const toggle = (code: string) => {
    const next = mine.includes(code) ? mine.filter((c) => c !== code) : [...mine, code];
    if (!next.length) return; // keep at least one airport; "Any" is the other option
    setMine(next);
    set({ airports: next });
  };
  const fromText = any ? 'Any Brazilian airport' : mine.join(', ');
  const tripName = meta.tripType === 'one_way' ? 'One-way' : 'Round-trip';
  const lengthText = q.nights?.min && q.nights.max ? (q.nights.min === q.nights.max ? `${q.nights.min} nights` : `${q.nights.min}–${q.nights.max} nights`)
    : q.nights?.min ? `${q.nights.min}+ nights` : q.nights?.max ? `up to ${q.nights.max} nights` : null;
  const summary = `${fromText} · ${winLabel(q.window)} · ${tripName}${lengthText ? ` · ${lengthText}` : ''}`;
  const scope = `${any ? 'Brazil' : mine.join(', ')} → ${regionName} in the next ${winLabel(q.window)}`;
  const n = feed?.fares.length ?? 0;
  const dealPct = Math.round(meta.minPctBelow * 100);
  const places = new Set(feed?.fares.map((f) => f.code)).size;
  const deals = feed?.fares.filter((f) => isDeal(f, meta.minPctBelow)).length ?? 0;

  const title = q.region === 'brazil_domestic' ? 'Brazil' : regionName;
  // A gateway shares its destination's usual price with the fares below, which say where that figure comes from.
  const rank = (g: GatewayEntry): Ranked => ({
    g, deal: isDeal(g, meta.minPctBelow),
    usual: usualOf(feed?.fares.find((f) => f.code === g.code && !f.dealId && f.baseline === g.baseline)?.usualSource ?? 'region'),
  });
  const chosen = sheet && rank(sheet);

  const retry = async () => {
    setRetrying(true);
    try { await api.retry(q); setQ({ ...q }); } catch (e) { setError(String((e as Error).message)); } finally { setRetrying(false); }
  };

  return (
    <>
      <header className="masthead">
        <div>
          <h1>{title}</h1>
          <p>{[
            'From Brazil',
            current && n ? `${places} destination${places > 1 ? 's' : ''}` : null,
            current && n ? (deals ? `${deals} deal${deals > 1 ? 's' : ''}` : 'no deal right now') : null,
            current && feed ? `updated ${ago(feed.updatedAt)}` : null,
          ].filter(Boolean).join(' · ')}</p>
        </div>
        <div role="tablist" aria-label="Destination region" className="tabs">
          {meta.regions.map((r) => (
            <button key={r.id} role="tab" aria-selected={r.id === q.region} className="tab" onClick={() => set({ region: r.id as RegionId })}>{r.name}</button>
          ))}
        </div>
      </header>

      <section className="filters" aria-label="Filters">
        <button className="filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
          <span className="filter-summary">{summary}</span>
          <span className="filters-toggle-cta">{filtersOpen ? 'Done' : 'Filters'}</span>
        </button>
        <div className="filters-body" data-open={filtersOpen}>
          <div className="fgroup">
            <span className="filter-label" id="from-label">Departing from</span>
            <AirportPicker airports={meta.airports} selected={mine} any={any} labelledBy="from-label"
              onMine={() => set({ airports: mine })} onAny={() => set({ airports: 'any' })} onToggle={toggle} />
          </div>
          <Seg label="Leaving within (months)" value={q.window} options={meta.windows.map((w) => ({ id: w, label: String(w), name: winLabel(w) }))} onChange={(w) => set({ window: w as WindowMonths })} />
          {meta.tripType === 'one_way' ? (
            <div className="fgroup">
              <span className="filter-label">Trip</span>
              <span className="filter-fixed">{tripName}</span>
            </div>
          ) : <Seg label="Nights away" value={lengthId(q.nights)} options={LENGTHS} onChange={(id) => set({ nights: LENGTHS.find((l) => l.id === id)!.nights })} />}
          <Seg label="Separate tickets" value={q.sep ? 'yes' : 'no'} options={[{ id: 'yes', label: 'Included' }, { id: 'no', label: 'No' }]}
            onChange={(v) => set({ sep: v === 'yes' })} hint="Often cheaper; you handle the connections" />
        </div>
      </section>

      {/* A new region's page is drawn from nothing: the last region's fares would sit under the wrong tab. */}
      {!current && <Loading bare />}
      {current && feed && <Cheapest list={feed.gateways.map(rank)} dealPct={dealPct}
        title={q.region === 'brazil_domestic' ? 'Cheapest trips within Brazil right now' : `Cheapest way into ${regionName} right now`}
        // Only Europe has a watched list of airports, so only there is one "new".
        newAirports={q.region === 'europe'} when={q.window === 1 ? 'month' : winLabel(q.window)} onOpen={setSheet} onWiden={q.window < 12 ? () => set({ window: 12 as WindowMonths }) : null} />}
      <FareSheet g={sheet} usual={chosen?.usual ?? 'average'} deal={chosen?.deal ?? false} airports={q.airports} window={q.window} nights={q.nights} onClose={() => setSheet(null)} />

      {current && feed && <section className="section" aria-live="polite" aria-busy={loading} aria-labelledby="deals-title">
          <>
            {/* The last answer stays on screen while a changed filter loads. */}
            {loading && <div className="progress" role="progressbar" aria-label="Loading"><div /></div>}
            <div className="list-head">
              <h2 id="deals-title">{q.region === 'brazil_domestic' ? 'All domestic fares' : `All fares to ${regionName}`}</h2>
              <span className="meta">{n ? `${places} destination${places > 1 ? 's' : ''} · ${n} fare${n > 1 ? 's' : ''}` : ''}</span>
            </div>
            {n > 0 && <p className="key">Crossed-out prices are the usual price for that route. Where we don't have one yet, we compare with the average for {q.region === 'brazil_domestic' ? 'trips within Brazil' : regionName}.</p>}
            {feed.notice && <div className="notice" role="status">{feed.notice}</div>}
            {n > 0 && <FareList key={q.region} fares={feed.fares} region={regionName} minPctBelow={meta.minPctBelow} airports={q.airports} window={q.window} compare={meta.compare} />}
            {n === 0 && (feed.coverage.status === 'empty' || feed.coverage.status === 'error' || feed.coverage.status === 'unknown') && (
              <div className="quiet">
                <h3>We couldn't get results for this route right now</h3>
                <p>Our current source didn't return fares for {scope}. This is usually a gap on our side, not a lack of flights. Fares almost certainly exist.</p>
                <div className="row">
                  <button className="btn btn-primary" disabled={retrying || feed.coverage.alternativeProviders === 0} onClick={retry}>{retrying ? 'Trying another source…' : 'Try another source'}</button>
                  {!any && <button className="btn btn-secondary" onClick={() => set({ airports: 'any' })}>Search from any Brazilian airport</button>}
                </div>
                <span className="small">
                  {feed.coverage.lastChecked ? `Last checked ${clock(feed.coverage.lastChecked)} via ${feed.coverage.provider}` : 'Not checked yet'} · {feed.coverage.alternativeProviders} other source{feed.coverage.alternativeProviders === 1 ? '' : 's'} available
                </span>
              </div>
            )}
            {n === 0 && (feed.coverage.status === 'ok' || feed.coverage.status === 'partial') && (
              <div className="quiet">
                <h3>No fares match these filters right now</h3>
                <p>We haven't seen a fare for {scope} in the last 7 days. Widen the filters, or check back after the next scan.</p>
                <div className="row">
                  {!any && <button className="btn btn-secondary" onClick={() => set({ airports: 'any' })}>Search from any Brazilian airport</button>}
                  {q.window < 12 && <button className="btn btn-secondary" onClick={() => set({ window: 12 as WindowMonths })}>Look 12 months ahead</button>}
                  {lengthText && <button className="btn btn-secondary" onClick={() => set({ nights: {} })}>Any trip length</button>}
                </div>
              </div>
            )}
          </>
      </section>}
    </>
  );
}

/** The shape of the page to come, so nothing jumps when the fares arrive. `bare` leaves out the title, which is already there. */
export function Loading({ bare = false }: { bare?: boolean }) {
  const bar = (width: string, height = 12) => <i className="sk" style={{ width, height }} />;
  return (
    <div className="loading" role="status">
      <span className="sr-only">Loading deals…</span>
      <div className="progress" aria-hidden><div /></div>
      {!bare && <div className="masthead" aria-hidden>{bar('280px', 64)}</div>}
      <div className="section" aria-hidden>
        {[1, 2, 3, 4, 5, 6].map((k) => (
          <div className="sk-row" key={k}>{bar('60%', 20)}{bar('70%')}{bar('40%')}{bar('65%')}{bar('70%', 16)}{bar('80%', 22)}</div>
        ))}
      </div>
    </div>
  );
}
