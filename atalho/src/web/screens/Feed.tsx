import { useEffect, useMemo, useRef, useState } from 'react';
import type { DealCard, DealTag, RegionId, TripType, WindowMonths } from '../../shared/types';
import { api, type Feed, type FeedQuery, type Meta } from '../client';
import { ago, brl, clock, dur } from '../format';

const TAG_CLASS: Record<DealTag, string> = {
  Direct: 'tag tag-neutral',
  'Self-transfer': 'tag tag-accent',
  "You didn't search this": 'tag tag-outline',
  'Unexpected gateway': 'tag tag-outline',
};
const TRIPS: { id: TripType; label: string }[] = [
  { id: 'one_way', label: 'One-way' }, { id: 'round_trip', label: 'Round-trip' }, { id: 'multi_city', label: 'Multi-city' }, { id: 'open_jaw', label: 'Open-jaw' },
];
const winLabel = (w: number) => `${w} month${w > 1 ? 's' : ''}`;
const KEY = 'atalho.filters.v1';

export function DealCardView({ d, pct }: { d: DealCard; pct: boolean }) {
  const badge = pct ? `−${Math.round((1 - d.price / d.typical) * 100)}% vs typical` : `${brl(d.typical - d.price)} below typical`;
  return (
    <a className="deal" href={`#/deal/${d.id}`} aria-label={`${d.city}, ${brl(d.price)}${d.selfTransfer ? ', separate tickets' : ''}`}>
      <div className="photo grayscale">Photo · {d.city}</div>
      <div className="deal-body">
        <div className="deal-top">
          <div><div className="deal-city">{d.city}</div><div className="deal-sub">{d.country} · {d.code}</div></div>
          <span className="badge">{badge}</span>
        </div>
        <div className="price-row"><span className="price">{brl(d.price)}</span><span className="typical">typical <s>{brl(d.typical)}</s></span></div>
        <dl className="facts">
          <dt>Route</dt><dd style={{ fontWeight: 600 }}>{d.route} · {d.stops}</dd>
          <dt>Dates</dt><dd>{d.dates}</dd>
          <dt>Travel</dt><dd>{d.durationMin ? dur(d.durationMin) : '—'} door to door</dd>
        </dl>
        <div className="tags">{d.tags.map((t) => <span key={t} className={TAG_CLASS[t]}>{t}</span>)}</div>
        {d.hasComparison && <span className="btn btn-primary" style={{ justifyContent: 'flex-start' }}>Compare {d.selfTransfer ? '' : 'other '}ways to get there →</span>}
      </div>
    </a>
  );
}

function Switch({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button role="switch" aria-checked={on} className="switch" onClick={onClick}>
      <span className="switch-track"><span className="switch-knob" /></span>{children}
    </button>
  );
}

export function FeedScreen() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [q, setQ] = useState<FeedQuery | null>(null);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(() => matchMedia('(min-width: 861px)').matches);
  const [retrying, setRetrying] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    Promise.all([api.meta(), api.prefs()]).then(([m, p]) => {
      setMeta(m);
      const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as FeedQuery | null;
      setQ(saved ?? { region: 'europe', airports: p.anyBrazilianAirport ? 'any' : p.homeAirports, window: p.windowMonths, trip: p.tripType, sep: p.includeSeparateTickets });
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
  const sel = q.airports === 'any' ? [] : q.airports;
  const toggle = (code: string) => set({ airports: sel.includes(code) ? sel.filter((c) => c !== code) : [...sel, code] });
  const summary = `${q.airports === 'any' ? 'Any Brazilian airport' : sel.join(', ') || 'No airports'} · ${winLabel(q.window)} · ${TRIPS.find((t) => t.id === q.trip)!.label}${q.sep ? ' · incl. separate tickets' : ''}`;
  const scope = `${q.airports === 'any' ? 'Brazil' : sel.join(', ') || 'your airports'} → ${regionName} in the next ${winLabel(q.window)}`;

  const retry = async () => {
    setRetrying(true);
    try { await api.retry(q); setQ({ ...q }); } catch (e) { setError(String((e as Error).message)); } finally { setRetrying(false); }
  };

  return (
    <>
      <header className="feed-head">
        <h1>Deals from Brazil</h1>
        <p>Fares well below typical, found for you. No destination or dates needed.</p>
      </header>
      <div role="tablist" aria-label="Destination region" className="tabs">
        {meta.regions.map((r) => (
          <button key={r.id} role="tab" aria-selected={r.id === q.region} className="tab" onClick={() => set({ region: r.id as RegionId })}>{r.name}</button>
        ))}
      </div>

      <section className="filters" aria-label="Filters">
        <div className="filters-row">
          <h6>Filters</h6>
          <span className="filter-summary">{summary}</span>
          <button className="btn btn-ghost" style={{ marginLeft: 'auto' }} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide filters' : 'Edit'}</button>
        </div>
        {open && (
          <div className="filters-body">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="filters-row">
                <span className="filter-label" id="dep-label">Departure airports</span>
                <span style={{ marginLeft: 'auto' }}><Switch on={q.airports === 'any'} onClick={() => set({ airports: q.airports === 'any' ? (sel.length ? sel : ['GRU']) : 'any' })}>Any Brazilian airport</Switch></span>
              </div>
              <div className="chips" role="group" aria-labelledby="dep-label" data-disabled={q.airports === 'any'}>
                {meta.airports.map((a) => (
                  <button key={a.code} className="chip" aria-pressed={q.airports !== 'any' && sel.includes(a.code)} title={a.city}
                    onClick={() => (q.airports === 'any' ? set({ airports: [a.code] }) : toggle(a.code))}>{a.code}</button>
                ))}
              </div>
            </div>
            <div className="filters-controls">
              <div className="field" style={{ display: 'flex', flexDirection: 'column' }}>
                <label id="win-label">Travel window</label>
                <div className="seg" role="radiogroup" aria-labelledby="win-label">
                  {meta.windows.map((w) => (
                    <label key={w} className="seg-opt"><input type="radio" name="win" checked={w === q.window} onChange={() => set({ window: w })} />{winLabel(w)}</label>
                  ))}
                </div>
              </div>
              <div className="field" style={{ display: 'flex', flexDirection: 'column' }}>
                <label id="trip-label">Trip type</label>
                <div className="seg" role="radiogroup" aria-labelledby="trip-label">
                  {TRIPS.map((t) => (
                    <label key={t.id} className="seg-opt"><input type="radio" name="trip" checked={t.id === q.trip} onChange={() => set({ trip: t.id })} />{t.label}</label>
                  ))}
                </div>
              </div>
              <span style={{ paddingBottom: 8 }}><Switch on={q.sep} onClick={() => set({ sep: !q.sep })}>Include separate-ticket itineraries</Switch></span>
            </div>
          </div>
        )}
      </section>

      {q.region === 'europe' && feed && feed.gateways.length > 0 && (
        <section className="strip" aria-label="Cheapest way into Europe right now">
          <div className="strip-head">
            <h3>Cheapest way into Europe right now</h3>
            <span>Last 7 days · lowest {feed.gateways.length ? 'fare' : ''} per entry airport · includes airports we don't usually watch</span>
          </div>
          <div className="strip-grid">
            {feed.gateways.map((g, i) => (
              <div className="gw" key={g.code}>
                <span className="gw-rank">0{i + 1}{g.monitored === 'unmonitored' ? ' · new' : g.monitored === 'promoted' ? ' · promoted' : ''}</span>
                <span className="gw-code">{g.code}</span>
                <span className="gw-city">{g.city} · from {g.from}</span>
                <span className="gw-price">{brl(g.price)}</span>
                <span className="gw-delta">{g.deltaVsLastWeek == null ? `${Math.round(g.pctBelow * 100)}% below usual` : g.deltaVsLastWeek === 0 ? 'No change' : `${g.deltaVsLastWeek < 0 ? '−' : '+'}${brl(Math.abs(g.deltaVsLastWeek))} vs last week`}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="deals" aria-live="polite" aria-busy={loading}>
        {!feed ? <Loading inline /> : (
          <>
            <div className="deals-meta">
              <strong>{feed.deals.length ? `${feed.deals.length} deal${feed.deals.length > 1 ? 's' : ''} to ${regionName}` : 'No deals to show'}</strong>
              <span>Updated {ago(feed.updatedAt)} · sorted by savings</span>
            </div>
            {feed.notice && <div className="notice" role="status">{feed.notice}</div>}
            {feed.deals.length > 0 && <div className="grid">{feed.deals.map((d) => <DealCardView key={d.id} d={d} pct />)}</div>}
            {feed.deals.length === 0 && (feed.coverage.status === 'empty' || feed.coverage.status === 'error' || feed.coverage.status === 'unknown') && (
              <div className="empty">
                <span className="tag tag-neutral">{scope}</span>
                <h3>We couldn't get results for this route right now</h3>
                <p>Our current source didn't return fares for {scope}. This is usually a gap on our side, not a lack of flights. Fares almost certainly exist.</p>
                <div className="row">
                  <button className="btn btn-primary" disabled={retrying || feed.coverage.alternativeProviders === 0} onClick={retry}>{retrying ? 'Trying another source…' : 'Try another source'}</button>
                  {q.airports !== 'any' && <button className="btn btn-secondary" onClick={() => set({ airports: 'any' })}>Search from any Brazilian airport</button>}
                </div>
                <span className="small">
                  {feed.coverage.lastChecked ? `Last checked ${clock(feed.coverage.lastChecked)} via ${feed.coverage.provider}` : 'Not checked yet'} · {feed.coverage.alternativeProviders} other source{feed.coverage.alternativeProviders === 1 ? '' : 's'} available
                </span>
              </div>
            )}
            {feed.deals.length === 0 && (feed.coverage.status === 'ok' || feed.coverage.status === 'partial') && (
              <div className="empty">
                <h3>No deals match these filters right now</h3>
                <p>We're getting fares for {scope}, but none are far enough below typical to show. Widen the window or airports, or check back after the next scan.</p>
                <div className="row">
                  {q.airports !== 'any' && <button className="btn btn-secondary" onClick={() => set({ airports: 'any' })}>Search from any Brazilian airport</button>}
                  {q.window < 12 && <button className="btn btn-secondary" onClick={() => set({ window: 12 as WindowMonths })}>Look 12 months ahead</button>}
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
