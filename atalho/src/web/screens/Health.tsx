import { useEffect, useState } from 'react';
import type { HealthResponse } from '../../shared/types';
import { api } from '../client';
import { num } from '../format';

const GROUPS = [{ id: 'airport', label: 'Airport' }, { id: 'region', label: 'Region' }, { id: 'provider', label: 'Provider' }, { id: 'window', label: 'Window' }] as const;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function Health() {
  const [h, setH] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState<(typeof GROUPS)[number]['id']>('airport');
  useEffect(() => { api.health().then(setH).catch((e) => setError(String(e.message ?? e))); }, []);
  if (error) return <div className="section"><div className="quiet"><h2>Health is unavailable</h2><p>{error}</p></div></div>;
  if (!h) return <div className="section"><p role="status">Loading…</p></div>;

  const spentPct = h.spent / h.totalCredits;
  const elapsed = h.dayOfPeriod / h.daysInPeriod;
  const rows = h.perf[group];
  const monthName = new Date(h.period + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (
    <>
      <header className="masthead masthead-page"><div><h1>Discovery status</h1><p>{monthName} · day {h.dayOfPeriod} of {h.daysInPeriod}</p></div></header>

      <section className="section" aria-label="Credit budget">
        <h2>Credit budget</h2>
        <dl className="figures">
          <div><dt>Spent</dt><dd>{num(h.spent)}</dd></div>
          <div><dt>Budget</dt><dd>{num(h.totalCredits)}</dd></div>
          <div><dt>Left</dt><dd>{num(Math.max(0, h.totalCredits - h.spent))}</dd></div>
          <div><dt>Share spent</dt><dd>{pct(spentPct)}</dd></div>
        </dl>
        <p className={h.projectedRunOut ? 'warn' : 'meta'}>
          {h.projectedRunOut
            ? `Pacing ahead: ${pct(elapsed)} of month elapsed. At this rate the budget runs out around ${new Date(h.projectedRunOut).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}.`
            : `On pace: ${pct(elapsed)} of month elapsed, ${pct(spentPct)} spent.`}
        </p>
        <div className="table-scroll">
          <table className="data">
            <thead><tr><th>Bucket</th><th>Share</th><th>Spent</th><th>Allocated</th><th>Left</th></tr></thead>
            <tbody>
              {h.buckets.map((b) => <tr key={b.bucket}><th scope="row">{b.name}</th><td>{pct(b.share)}</td><td>{num(b.spent)}</td><td>{num(b.allocated)}</td><td>{num(Math.max(0, b.allocated - b.spent))}</td></tr>)}
            </tbody>
          </table>
        </div>
        <p className="meta">Gap recovery is capped and can't draw on discovery.</p>
        {h.reallocations.length > 0 && (
          <div className="log">
            <h3>Reallocations</h3>
            {h.reallocations.slice(0, 6).map((r, i) => <div key={i}><strong>{h.buckets.find((b) => b.bucket === r.bucket)?.name ?? r.bucket}</strong> {pct(r.from)} → {pct(r.to)}<div className="small">{r.reason}</div></div>)}
          </div>
        )}
      </section>

      <section className="section" aria-label="Performance">
        <div className="list-head">
          <h2>Performance</h2>
          <div className="seg" role="radiogroup" aria-label="Group by">
            {GROUPS.map((g) => <label className="seg-opt" key={g.id}><input type="radio" name="grp" checked={g.id === group} onChange={() => setGroup(g.id)} />{g.label}</label>)}
          </div>
        </div>
        <div className="table-scroll">
          <table className="data">
            <thead><tr><th>{GROUPS.find((g) => g.id === group)!.label}</th><th>Searches</th><th>Credits</th><th title="Empty responses are coverage signals, not proof of no flights">Empty / err</th><th>Deals</th><th>Deals per 1k credits</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <th scope="row">{r.name}</th>
                  <td>{num(r.searches)}</td>
                  <td>{num(r.credits)}</td>
                  <td>{num(r.empty)} / {num(r.errors)}</td>
                  <td>{r.deals.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}</td>
                  <td className={r.dealsPer1k ? undefined : 'warn'}>{r.dealsPer1k.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && <p className="meta">No searches yet this period.</p>}
      </section>

      <section className="section" aria-label="Coverage gaps">
        <h2>Coverage gaps</h2>
        <p className="meta">Combinations returning empty results repeatedly in the last 14 days. Empty means our source had nothing, not that no flights exist.</p>
        {h.gaps.length === 0 ? <p className="meta">No persistent gaps.</p> : (
          <div className="gaps">
            {h.gaps.map((g) => (
              <div className="gap" key={g.key}>
                <span className="warn">{g.streak} empty runs · {g.status}</span>
                <strong>{g.airport} → {g.region.replace('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())}</strong>
                <span className="small">{g.provider} · {g.windows.length >= 5 ? 'all windows' : `${g.windows.join(', ')} months`}</span>
                <span className="small">Last result: {g.lastOk ? new Date(g.lastOk).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : 'never'}</span>
                <span className="small">{g.evidence}</span>
                <span>{g.action}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
