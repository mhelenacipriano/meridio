import { useEffect, useMemo, useRef, useState } from 'react';
import { dateRange } from '../../shared/dates';
import type { DealCard, DealTag, GatewayEntry, RegionId, TripType, WindowMonths } from '../../shared/types';
import { api, type Feed, type FeedQuery, type Meta } from '../client';
import { ago, brl, clock, dur, flightsLink } from '../format';

const TAG_CLASS: Record<DealTag, string> = {
  Direct: 'tag tag-neutral',
  'Self-transfer': 'tag tag-accent',
  "You didn't search this": 'tag tag-outline',
  'Unexpected gateway': 'tag tag-outline',
};
const winLabel = (w: number) => `${w} month${w > 1 ? 's' : ''}`;
const KEY = 'atalho.filters.v2';
const tripLabel = (t: TripType) => (t === 'one_way' ? 'one-way' : 'round-trip');

export function DealCardView({ d, pct }: { d: DealCard; pct: boolean }) {
  const save = Math.round((1 - d.price / d.typical) * 100);
  const badge = pct ? `−${save}% vs typical` : `${brl(d.typical - d.price)} below typical`;
  const from = d.route.split(' ')[0];
  return (
    <a className="deal" href={`#/deal/${d.id}`} aria-label={`${d.city}, ${brl(d.price)}, ${save}% below typical${d.selfTransfer ? ', separate tickets' : ''}`}>
      <div className="deal-hero" aria-hidden>
        <span className="deal-hero-from">from {from}</span>
        <span className="deal-hero-code">{d.code}</span>
      </div>
      <div className="deal-body">
        <div className="deal-top">
          <div><div className="deal-city">{d.city}</div><div className="deal-sub">{d.country}</div></div>
          <span className="badge">{badge}</span>
        </div>
        <div className="price-row"><span className="price">{brl(d.price)}</span><span className="typical">typical <s>{brl(d.typical)}</s></span></div>
        <dl className="facts">
          <dt>Dates</dt><dd style={{ fontWeight: 600 }}>{d.dates}</dd>
          <dt>Route</dt><dd>{d.route} · {d.stops}</dd>
          <dt>Travel</dt><dd>{d.durationMin ? dur(d.durationMin) : '—'} door to door</dd>
        </dl>
        {d.tags.length > 0 && <div className="tags">{d.tags.map((t) => <span key={t} className={TAG_CLASS[t]}>{t}</span>)}</div>}
        <span className="deal-cta">{d.hasComparison ? 'Compare ways to get there' : 'See details'} <span aria-hidden>→</span></span>
      </div>
    </a>
  );
}

function Switch({ on, onClick, children, hint }: { on: boolean; onClick: () => void; children: React.ReactNode; hint?: string }) {
  return (
    <button role="switch" aria-checked={on} className="switch" onClick={onClick}>
      <span className="switch-track"><span className="switch-knob" /></span>
      <span className="switch-text"><span>{children}</span>{hint && <span className="switch-hint">{hint}</span>}</span>
    </button>
  );
}

function Seg<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string; short?: string }[]; onChange: (v: T) => void }) {
  const id = `seg-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="fgroup">
      <span className="filter-label" id={id}>{label}</span>
      <div className="seg" role="radiogroup" aria-labelledby={id}>
        {options.map((o) => (
          <label key={String(o.id)} className="seg-opt"><input type="radio" name={id} checked={o.id === value} onChange={() => onChange(o.id)} />
            {o.short ? <><span className="lbl-long">{o.label}</span><span className="lbl-short" aria-hidden>{o.short}</span></> : o.label}
          </label>
        ))}
      </div>
    </div>
  );
}

/** A fare seen in broad discovery that hasn't been checked in detail yet. */
function FareSheet({ g, airports, window: months, onClose }: { g: GatewayEntry | null; airports: string[] | 'any'; window: WindowMonths; onClose: () => void }) {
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
      const r = await api.checkFare(g.code, airports, months);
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
            <span className="card-kicker">Spotted in our scan</span>
            <button className="sheet-x" aria-label="Close" onClick={() => ref.current?.close()} disabled={state.kind === 'checking'}>×</button>
          </div>
          <h2 id="sheet-title" className="sheet-title">{g.city} <span>{g.code}</span></h2>
          <p className="sheet-sub">From {g.from} · {tripLabel(g.tripType)} · {dateRange(g.departDate, g.returnDate)}</p>
          <div className="price-row">
            <span className="price">{brl(g.price)}</span>
            <span className="typical">usually <s>{brl(g.baseline)}</s></span>
          </div>
          <span className="badge" style={{ alignSelf: 'flex-start' }}>{Math.round(g.pctBelow * 100)}% below usual</span>
          <p className="sheet-note">
            This is the lowest fare our broad scan saw in the last 7 days. We haven't checked the full trip yet: exact times, baggage,
            connections, or whether a separate-ticket route is cheaper.
          </p>
          {state.kind === 'error' && <div className="notice notice-error" role="alert">{state.message}</div>}
          {g.dealId && g.dealPrice != null && (
            <div className="sheet-deal">
              <strong>We've already checked a trip to {g.city}: {brl(g.dealPrice)} in total.</strong>
              <span>That price includes baggage and any transfers, and may be for different dates or a different airport.</span>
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
            <a className="btn btn-secondary" href={flightsLink({ from: g.from, to: g.code, departDate: g.departDate, returnDate: g.returnDate })} target="_blank" rel="noreferrer">
              Open in Google Flights ↗
            </a>
          </div>
          {!g.dealId && <span className="small">{state.kind === 'checking' ? 'This can take up to a minute.' : 'Checking uses a few searches from this month’s budget.'}</span>}
        </div>
      )}
    </dialog>
  );
}

function Gateways({ feed, when, onOpen, onWiden }: { feed: Feed; when: string; onOpen: (g: GatewayEntry) => void; onWiden: (() => void) | null }) {
  return (
    <section className="strip" aria-labelledby="strip-title">
      <div className="strip-head">
        <h3 id="strip-title">Cheapest way into Europe right now</h3>
        <span>Lowest fare per entry airport for departures in the next {when}, seen in the last 7 days.</span>
      </div>
      {feed.gateways.length === 0 && (
        <div className="strip-empty">
          <span>No fares seen yet for departures in the next {when}.</span>
          {onWiden && <button className="btn btn-secondary" onClick={onWiden}>Look 12 months ahead</button>}
        </div>
      )}
      <ol className="strip-grid">
        {feed.gateways.map((g, i) => {
          const inner = (
            <>
              <span className="gw-rank">0{i + 1}{g.monitored === 'unmonitored' ? ' · new' : ''}</span>
              <span className="gw-code">{g.code}</span>
              <span className="gw-city">{g.city} · from {g.from}</span>
              <span className="gw-price">{brl(g.price)}</span>
              <span className="gw-delta">{Math.round(g.pctBelow * 100)}% below usual · {dateRange(g.departDate, g.returnDate).replace(/ \d{4}$/, '')}</span>
              <span className="gw-cta">See this fare <span aria-hidden>→</span></span>
            </>
          );
          return (
            <li key={g.code}>
              <button className="gw" onClick={() => onOpen(g)} aria-haspopup="dialog"
                aria-label={`${g.city}, ${brl(g.price)} from ${g.from}, ${Math.round(g.pctBelow * 100)}% below usual. See this fare`}>{inner}</button>
            </li>
          );
        })}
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
  const [editAirports, setEditAirports] = useState(false);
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
  if (error && !feed) return <div className="deals"><div className="empty"><h3>Can't reach Atalho right now</h3><p>{error}</p></div></div>;
  if (!meta || !q) return <Loading />;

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
  const summary = `${fromText} · ${winLabel(q.window)} · ${tripName}`;
  const scope = `${any ? 'Brazil' : mine.join(', ')} → ${regionName} in the next ${winLabel(q.window)}`;
  const n = feed?.deals.length ?? 0;

  const retry = async () => {
    setRetrying(true);
    try { await api.retry(q); setQ({ ...q }); } catch (e) { setError(String((e as Error).message)); } finally { setRetrying(false); }
  };

  return (
    <>
      <header className="feed-head">
        <h1>Deals from Brazil</h1>
        <p>We scan fares from Brazilian airports and show the ones well below their usual price. No destination or dates needed.</p>
      </header>
      <div role="tablist" aria-label="Destination region" className="tabs">
        {meta.regions.map((r) => (
          <button key={r.id} role="tab" aria-selected={r.id === q.region} className="tab" onClick={() => set({ region: r.id as RegionId })}>{r.name}</button>
        ))}
      </div>

      <section className="filters" aria-label="Filters">
        <button className="filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
          <span className="filter-summary">{summary}</span>
          <span className="filters-toggle-cta">{filtersOpen ? 'Done' : 'Filters'}</span>
        </button>
        <div className="filters-body" data-open={filtersOpen}>
          <div className="filters-controls">
            <div className="fgroup">
              <span className="filter-label" id="from-label">Departing from</span>
              <div className="seg" role="radiogroup" aria-labelledby="from-label">
                <label className="seg-opt"><input type="radio" name="from" checked={!any} onChange={() => set({ airports: mine })} />My airports</label>
                <label className="seg-opt"><input type="radio" name="from" checked={any} onChange={() => set({ airports: 'any' })} />Any Brazilian airport</label>
              </div>
              {!any && (
                <button className="linkbtn" aria-expanded={editAirports} onClick={() => setEditAirports(!editAirports)}>
                  {mine.join(', ')} · {editAirports ? 'done' : 'change'}
                </button>
              )}
            </div>
            <Seg label="When" value={q.window} options={meta.windows.map((w) => ({ id: w, label: winLabel(w), short: `${w} mo` }))} onChange={(w) => set({ window: w as WindowMonths })} />
            <div className="fgroup">
              <span className="filter-label">Trip</span>
              <span className="filter-fixed">{tripName}</span>
            </div>
            <Switch on={q.sep} onClick={() => set({ sep: !q.sep })} hint="Often cheaper; you handle the connections">Include separate tickets</Switch>
          </div>
          {!any && editAirports && (
            <div className="airport-picker">
              <span className="filter-label" id="ap-label">Your airports. We'll show deals departing from these.</span>
              <div className="chips" role="group" aria-labelledby="ap-label">
                {meta.airports.map((a) => (
                  <button key={a.code} className="chip" aria-pressed={mine.includes(a.code)} onClick={() => toggle(a.code)}>
                    <strong>{a.code}</strong> <span className="chip-city">{a.city}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {q.region === 'europe' && feed && <Gateways feed={feed} when={q.window === 1 ? 'month' : winLabel(q.window)} onOpen={setSheet} onWiden={q.window < 12 ? () => set({ window: 12 as WindowMonths }) : null} />}
      <FareSheet g={sheet} airports={q.airports} window={q.window} onClose={() => setSheet(null)} />

      <section className="deals" aria-live="polite" aria-busy={loading} aria-labelledby="deals-title">
        {!feed ? <Loading inline /> : (
          <>
            <div className="deals-meta">
              <h2 id="deals-title" className="deals-title">{n ? `${n} deal${n > 1 ? 's' : ''} to ${regionName}` : `Deals to ${regionName}`}</h2>
              <span>{n > 1 ? 'Biggest saving first · ' : ''}updated {ago(feed.updatedAt)}</span>
            </div>
            {feed.notice && <div className="notice" role="status">{feed.notice}</div>}
            {n > 0 && (feed.more.anyAirport > 0 || feed.more.window12 > 0) && (
              <div className="more" role="note">
                <span>More deals are out there:</span>
                {feed.more.anyAirport > 0 && <button className="chip chip-more" onClick={() => set({ airports: 'any' })}>+{feed.more.anyAirport} from other Brazilian airports</button>}
                {feed.more.window12 > 0 && <button className="chip chip-more" onClick={() => set({ window: 12 as WindowMonths })}>+{feed.more.window12} up to 12 months ahead</button>}
              </div>
            )}
            {n > 0 && <div className="grid">{feed.deals.map((d) => <DealCardView key={d.id} d={d} pct />)}</div>}
            {n === 0 && (feed.coverage.status === 'empty' || feed.coverage.status === 'error' || feed.coverage.status === 'unknown') && (
              <div className="empty">
                <span className="tag tag-neutral">{scope}</span>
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
              <div className="empty">
                <h3>No deals match these filters right now</h3>
                <p>
                  We're getting fares for {scope}, but none are far enough below their usual price to show.
                  {feed.more.anyAirport + feed.more.window12 > 0 ? ' Wider filters have some:' : ' Widen the filters, or check back after the next scan.'}
                </p>
                <div className="row">
                  {!any && <button className="btn btn-secondary" onClick={() => set({ airports: 'any' })}>{feed.more.anyAirport ? `Show ${feed.more.anyAirport} from any Brazilian airport` : 'Search from any Brazilian airport'}</button>}
                  {q.window < 12 && <button className="btn btn-secondary" onClick={() => set({ window: 12 as WindowMonths })}>{feed.more.window12 ? `Show ${feed.more.window12} up to 12 months ahead` : 'Look 12 months ahead'}</button>}
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

export function Loading({ inline }: { inline?: boolean }) {
  return (
    <div className={inline ? '' : 'deals'} style={{ display: 'flex', flexDirection: 'column', gap: 14 }} aria-busy="true">
      <h3 style={{ margin: 0 }}>Loading deals…</h3>
      <div className="progress"><div style={{ width: '40%' }} /></div>
      <div className="grid">
        {[1, 2, 3, 4].map((k) => (
          <div className="sk" key={k}><div className="sk-img" /><div className="sk-lines"><div style={{ height: 14, width: '60%' }} /><div style={{ height: 24, width: '45%', background: 'var(--color-neutral-300)' }} /><div style={{ height: 10, width: '80%' }} /></div></div>
        ))}
      </div>
    </div>
  );
}
