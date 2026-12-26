import { useEffect, useMemo, useRef, useState } from 'react';
import { nightsBetween, type TripLength } from '../../shared/dates';
import type { GatewayEntry, RegionId, TripType, WindowMonths } from '../../shared/types';
import { api, type Feed, type FeedQuery, type Meta } from '../client';
import { AirportPicker } from '../AirportPicker';
import { FareList } from '../FareList';
import { flightOrigins, isDeal, usualOf, type Usual } from '../fares';
import { ago, brl, clock, flightsLink } from '../format';
import { city, count, range, t, tx } from '../i18n';
import { Saving, Was } from '../ui';

const winLabel = (w: number) => count(w, '{n} month', '{n} months');
const period = (w: number) => count(w, 'in the next month', 'in the next {n} months');
const KEY = 'atalho.filters.v2';
const tripLabel = (t: TripType) => (t === 'one_way' ? 'one-way' : 'round-trip');

/** Nights away to choose from: any, exactly 1 to 15, or more than that. */
const EXACT_NIGHTS = Array.from({ length: 15 }, (_, i) => i + 1);
const nightsId = (n?: TripLength) => (n?.min && n.min === n.max && n.min <= 15 ? String(n.min) : n?.min === 16 && !n.max ? '15+' : '');
const nightsOf = (id: string): TripLength => (id === '15+' ? { min: 16 } : id ? { min: Number(id), max: Number(id) } : {});

function Nights({ value, onChange }: { value?: TripLength; onChange: (n: TripLength) => void }) {
  return (
    <div className="fgroup">
      <label className="filter-label" htmlFor="nights">{t('Nights away')}</label>
      <select id="nights" className="filter-select" value={nightsId(value)} onChange={(e) => onChange(nightsOf(e.target.value))}>
        <option value="">{t('Any')}</option>
        {EXACT_NIGHTS.map((n) => <option key={n} value={n}>{count(n, '{n} night', '{n} nights')}</option>)}
        <option value="15+">{t('15+ nights')}</option>
      </select>
    </div>
  );
}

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
function FareSheet({ g, usual, red, airports, window: months, nights, onClose }: { g: GatewayEntry | null; usual: Usual; red: boolean; airports: string[] | 'any'; window: WindowMonths; nights?: TripLength; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'checking' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (g && !el.open) { setState({ kind: 'idle' }); el.showModal(); }
    if (!g && el.open) el.close();
  }, [g]);

  // The checked trip the server knows of may be another airport's or other dates.
  const other = g?.dealTrip;
  const isThisTrip = !!g?.dealId && !!other && other.departDate === g.departDate && other.returnDate === g.returnDate
    && (g.from ? other.from === g.from : g.origins.includes(other.from ?? ''));

  const check = async () => {
    if (!g) return;
    setState({ kind: 'checking' });
    try {
      // Price exactly what the card shows: its airport and dates.
      const r = await api.checkFare(g.code, g.from ? [g.from] : airports, months, g, nights, g.tripType);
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
              <h2 id="sheet-title" className="sheet-title">{city(g.city)}</h2>
              <p className="sheet-sub">{g.code} · {t('from {x}', { x: g.from ?? g.origins.join(t(' or ')) })}</p>
            </div>
            <button className="sheet-x" aria-label={t('Close')} onClick={() => ref.current?.close()} disabled={state.kind === 'checking'}>×</button>
          </div>
          <div className="sheet-price">
            <Was price={g.price} baseline={g.baseline} usual={usual} />
            <span className="price">{brl(g.price)}</span>
            <Saving price={g.price} baseline={g.baseline} usual={usual} red={red} />
          </div>
          <dl className="sheet-facts">
            <div><dt>{t('Dates')}</dt><dd>{range(g.departDate, g.returnDate)}</dd></div>
            {g.returnDate && <div><dt>{t('Nights')}</dt><dd>{nightsBetween(g.departDate, g.returnDate)}</dd></div>}
            <div><dt>{t('Trip')}</dt><dd>{t(g.tripType === 'one_way' ? 'One way' : 'Round trip')}</dd></div>
          </dl>
          {!g.from && <p className="sheet-note">{t("Our scan asked about {x} together and wasn't told which one this fare leaves from. Checking the full price finds out.", { x: g.origins.join(', ') })}</p>}
          {g.cached && <p className="sheet-note">{t('This price comes from searches people made on Aviasales in the last couple of days. Confirm it before counting on it.')} {g.link && <a href={g.link} target="_blank" rel="noreferrer">{t('Open on Aviasales')} ↗</a>}</p>}
          <p className="sheet-note">
            {t("This is the lowest fare our broad scan saw in the last 7 days. We haven't checked the full trip yet: exact times, connections, or whether a separate-ticket route is cheaper.")}
          </p>
          {state.kind === 'error' && <div className="notice notice-error" role="alert">{tx(state.message)}</div>}
          {g.dealId && g.dealPrice != null && (
            <div className="sheet-checked">
              <strong>{isThisTrip
                ? t("We've already checked this trip: {price} in total.", { price: brl(g.dealPrice) })
                : other?.from
                  ? t("We've also checked a different trip to {city}, from {x} on {dates}: {price} in total.", { city: city(g.city), x: other.from, dates: range(other.departDate, other.returnDate), price: brl(g.dealPrice) })
                  : t("We've also checked a different trip to {city}: {price} in total.", { city: city(g.city), price: brl(g.dealPrice) })}</strong>
              <span>{t('That price includes any transfers but no bags.')}</span>
              {!isThisTrip && <a className="line-link" href={`#/deal/${g.dealId}`} onClick={() => ref.current?.close()}>{t('See that trip')}</a>}
            </div>
          )}
          <div className="sheet-actions">
            {isThisTrip
              ? <a className="btn btn-primary" href={`#/deal/${g.dealId}`} onClick={() => ref.current?.close()}>{t('See the checked trip')}</a>
              : (
                <button className="btn btn-primary" onClick={check} disabled={state.kind === 'checking'} aria-busy={state.kind === 'checking'}>
                  {t(state.kind === 'checking' ? 'Checking live prices…' : 'Check full price & options')}
                </button>
              )}
            {flightOrigins(g, airports).map((from) => (
              <a key={from} className="btn btn-secondary" href={flightsLink({ from, to: g.code, departDate: g.departDate, returnDate: g.returnDate })} target="_blank" rel="noreferrer">
                {g.from ? t('Open in Google Flights') : t('Google Flights from {x}', { x: from })} ↗
              </a>
            ))}
          </div>
          {!isThisTrip && <span className="small">{t(state.kind === 'checking' ? 'This can take up to a minute.' : 'Checking uses a few searches from this month’s budget.')}</span>}
        </div>
      )}
    </dialog>
  );
}

interface Ranked { g: GatewayEntry; usual: Usual; red: boolean }

const tripNote = (g: GatewayEntry) => [range(g.departDate, g.returnDate).replace(/ \d{4}$/, ''), g.cached ? t('to confirm') : null].filter(Boolean).join(' · ');

function Cheapest({ list, title, newAirports, when, dealPct, onOpen, onWiden }: { list: Ranked[]; title: string; newAirports: boolean; when: string; dealPct: number; onOpen: (g: GatewayEntry) => void; onWiden: (() => void) | null }) {
  const isNew = (g: GatewayEntry) => (newAirports && g.monitored === 'unmonitored' ? ` · ${t('new')}` : '');
  const from = (g: GatewayEntry) => g.from ?? g.origins.join('/');
  const label = ({ g, usual }: Ranked) => `${city(g.city)}, ${brl(g.price)} ${t('from {x}', { x: g.from ?? g.origins.join(t(' or ')) })}, ${t(usual === 'own' ? 'usually' : 'average')} ${brl(g.baseline)}. ${t('See this fare')}`;
  return (
    <section className="cheapest" aria-labelledby="cheapest-title">
      <div className="cheapest-head">
        <h2 id="cheapest-title">{title}</h2>
        <p className="cheapest-note">{t('Cheapest seen for departures {when}. Not all are deals: a deal is at least {pct}% below usual.', { when, pct: dealPct })}</p>
      </div>
      {!list.length && (
        <div className="quiet">
          <p>{t('No fares seen yet for departures {when}.', { when })}</p>
          {onWiden && <button className="btn btn-secondary" onClick={onWiden}>{t('Look 12 months ahead')}</button>}
        </div>
      )}
      <ol className="strip">
        {list.map(({ g, usual, red }, i) => (
          <li key={g.code}>
            <button onClick={() => onOpen(g)} aria-haspopup="dialog" aria-label={label({ g, usual, red })}>
              <span className="strip-rank">{String(i + 1).padStart(2, '0')}{isNew(g)}</span>
              <span className="strip-code">{g.code}</span>
              <span className="strip-city">{city(g.city)} · {t('from {x}', { x: from(g) })}</span>
              <span className="strip-price"><Was price={g.price} baseline={g.baseline} usual={usual} /><span className="price">{brl(g.price)}</span></span>
              <Saving price={g.price} baseline={g.baseline} usual={usual} red={red} />
              <span className="strip-city">{tripNote(g)}</span>
              <span className="strip-cta">{t('See this fare')} <span aria-hidden>→</span></span>
            </button>
          </li>
        ))}
      </ol>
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
      if (!(m.tripTypes ?? [m.tripType]).some((x) => x === initial.trip)) initial.trip = m.tripType;
      // A range saved by an earlier version has no entry in the list.
      initial.nights = initial.trip === 'one_way' ? {} : nightsOf(nightsId(initial.nights));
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

  const rawRegion = useMemo(() => meta?.regions.find((r) => r.id === q?.region)?.name ?? '', [meta, q]);
  const regionName = t(rawRegion);
  if (error && !feed) return <div className="section"><div className="quiet"><h2>{t("Can't reach Meridio right now")}</h2><p>{tx(error)}</p></div></div>;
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
  const fromText = any ? t('Any Brazilian airport') : mine.join(', ');
  const lengthText = nightsId(q.nights) === '15+' ? t('15+ nights') : q.nights?.min ? count(q.nights.min, '{n} night', '{n} nights') : null;
  const tripName = t(q.trip === 'one_way' ? 'One-way' : 'Round-trip');
  const summary = `${fromText} · ${winLabel(q.window)} · ${tripName}${lengthText ? ` · ${lengthText}` : ''}`;
  const scope = `${any ? t('Brazil') : mine.join(', ')} → ${regionName} ${period(q.window)}`;
  const n = feed?.fares.length ?? 0;
  const dealPct = Math.round(meta.minPctBelow * 100);
  const places = new Set(feed?.fares.map((f) => f.code)).size;
  const deals = feed?.fares.filter((f) => isDeal(f, meta.minPctBelow)).length ?? 0;

  const title = q.region === 'brazil_domestic' ? t('Brazil') : regionName;
  // A gateway shares its destination's usual price with the fares below, which say where that figure comes from.
  const rank = (g: GatewayEntry): Ranked => ({
    g, red: g.pctBelow >= meta.minPctBelow,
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
            t('From Brazil'),
            current && n ? count(places, '{n} destination', '{n} destinations') : null,
            current && n ? (deals ? count(deals, '{n} deal', '{n} deals') : t('no deal right now')) : null,
            current && feed ? t('updated {x}', { x: ago(feed.updatedAt) }) : null,
          ].filter(Boolean).join(' · ')}</p>
        </div>
        <div role="tablist" aria-label={t('Destination region')} className="tabs">
          {meta.regions.map((r) => (
            <button key={r.id} role="tab" aria-selected={r.id === q.region} className="tab" onClick={() => set({ region: r.id as RegionId })}>{t(r.name)}</button>
          ))}
        </div>
      </header>

      <section className="filters" aria-label={t('Filters')}>
        <button className="filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
          <span className="filter-summary">{summary}</span>
          <span className="filters-toggle-cta">{t(filtersOpen ? 'Done' : 'Filters')}</span>
        </button>
        <div className="filters-body" data-open={filtersOpen}>
          <div className="fgroup">
            <span className="filter-label" id="from-label">{t('Departing from')}</span>
            <AirportPicker airports={meta.airports} selected={mine} any={any} labelledBy="from-label"
              onMine={() => set({ airports: mine })} onAny={() => set({ airports: 'any' })} onToggle={toggle} />
          </div>
          <Seg label={t('Leaving within (months)')} value={q.window} options={meta.windows.map((w) => ({ id: w, label: String(w), name: winLabel(w) }))} onChange={(w) => set({ window: w as WindowMonths })} />
          {(meta.tripTypes?.length ?? 0) > 1 ? (
            <Seg label={t('Trip')} value={q.trip} options={[{ id: 'round_trip' as TripType, label: t('Round trip') }, { id: 'one_way' as TripType, label: t('One way') }]}
              onChange={(v) => set({ trip: v, nights: {} })} />
          ) : (
            <div className="fgroup">
              <span className="filter-label">{t('Trip')}</span>
              <span className="filter-fixed">{tripName}</span>
            </div>
          )}
          {q.trip === 'round_trip' && <Nights value={q.nights} onChange={(nights) => set({ nights })} />}
          <Seg label={t('Separate tickets')} value={q.sep ? 'yes' : 'no'} options={[{ id: 'yes', label: t('Included') }, { id: 'no', label: t('No') }]}
            onChange={(v) => set({ sep: v === 'yes' })} hint={t('Often cheaper; you handle the connections')} />
        </div>
      </section>

      {/* A new region's page is drawn from nothing: the last region's fares would sit under the wrong tab. */}
      {!current && <Loading bare />}
      {current && feed && <Cheapest list={feed.gateways.map(rank)} dealPct={dealPct}
        title={q.region === 'brazil_domestic' ? t('Cheapest trips within Brazil right now') : t('Cheapest way into {region} right now', { region: regionName })}
        // Only Europe has a watched list of airports, so only there is one "new".
        newAirports={q.region === 'europe'} when={period(q.window)} onOpen={setSheet} onWiden={q.window < 12 ? () => set({ window: 12 as WindowMonths }) : null} />}
      <FareSheet g={sheet} usual={chosen?.usual ?? 'average'} red={chosen?.red ?? false} airports={q.airports} window={q.window} nights={q.nights} onClose={() => setSheet(null)} />

      {current && feed && <section className="section" aria-live="polite" aria-busy={loading} aria-labelledby="deals-title">
          <>
            {/* The last answer stays on screen while a changed filter loads. */}
            {loading && <div className="progress" role="progressbar" aria-label={t('Loading')}><div /></div>}
            <div className="list-head">
              <h2 id="deals-title">{q.region === 'brazil_domestic' ? t('All domestic fares') : t('All fares to {region}', { region: regionName })}</h2>
              <span className="meta">{n ? `${count(places, '{n} destination', '{n} destinations')} · ${count(n, '{n} fare', '{n} fares')}` : ''}</span>
            </div>
            {n > 0 && <p className="key">{q.region === 'brazil_domestic' ? t("Crossed-out prices are the usual price for that route. Where we don't have one yet, we compare with the average for trips within Brazil.") : t("Crossed-out prices are the usual price for that route. Where we don't have one yet, we compare with the average for {region}.", { region: regionName })}</p>}
            {feed.notice && <div className="notice" role="status">{tx(feed.notice)}</div>}
            {n > 0 && <FareList key={`${q.region}-${q.trip}`} trip={q.trip} fares={feed.fares} region={regionName} minPctBelow={meta.minPctBelow} airports={q.airports} window={q.window} compare={meta.compare} />}
            {n === 0 && (feed.coverage.status === 'empty' || feed.coverage.status === 'error' || feed.coverage.status === 'unknown') && (
              <div className="quiet">
                <h3>{t("We couldn't get results for this route right now")}</h3>
                <p>{t("Our current source didn't return fares for {scope}. This is usually a gap on our side, not a lack of flights. Fares almost certainly exist.", { scope })}</p>
                <div className="row">
                  {q.trip === meta.tripType && <button className="btn btn-primary" disabled={retrying || feed.coverage.alternativeProviders === 0} onClick={retry}>{t(retrying ? 'Trying another source…' : 'Try another source')}</button>}
                  {!any && <button className="btn btn-secondary" onClick={() => set({ airports: 'any' })}>{t('Search from any Brazilian airport')}</button>}
                </div>
                <span className="small">
                  {feed.coverage.lastChecked ? t('Last checked {time} via {source}', { time: clock(feed.coverage.lastChecked), source: feed.coverage.provider ?? '' }) : t('Not checked yet')} · {count(feed.coverage.alternativeProviders, '{n} other source available', '{n} other sources available')}
                </span>
              </div>
            )}
            {n === 0 && (feed.coverage.status === 'ok' || feed.coverage.status === 'partial') && (
              <div className="quiet">
                <h3>{t('No fares match these filters right now')}</h3>
                <p>{t("We haven't seen a fare for {scope} in the last 7 days. Widen the filters, or check back after the next scan.", { scope })}</p>
                <div className="row">
                  {!any && <button className="btn btn-secondary" onClick={() => set({ airports: 'any' })}>{t('Search from any Brazilian airport')}</button>}
                  {q.window < 12 && <button className="btn btn-secondary" onClick={() => set({ window: 12 as WindowMonths })}>{t('Look 12 months ahead')}</button>}
                  {lengthText && <button className="btn btn-secondary" onClick={() => set({ nights: {} })}>{t('Any trip length')}</button>}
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
      <span className="sr-only">{t('Loading deals…')}</span>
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
