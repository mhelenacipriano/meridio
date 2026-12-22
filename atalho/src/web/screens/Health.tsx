import { useEffect, useState } from 'react';
import type { HealthResponse } from '../../shared/types';
import { api } from '../client';
import { num } from '../format';

const GROUPS = [{ id: 'airport', label: 'Airport' }, { id: 'region', label: 'Region' }, { id: 'provider', label: 'Provider' }, { id: 'window', label: 'Window' }] as const;
const COLORS: Record<string, [string, string]> = {
  br_europe: ['var(--color-accent)', 'var(--color-accent-200)'],
  br_domestic: ['var(--color-text)', 'var(--color-neutral-300)'],
  other_intl: ['var(--color-neutral-600)', 'var(--color-neutral-200)'],
  recovery: ['var(--color-accent-700)', 'var(--color-accent-100)'],
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function Health() {
  const [h, setH] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState<(typeof GROUPS)[number]['id']>('airport');
  useEffect(() => { api.health().then(setH).catch((e) => setError(String(e.message ?? e))); }, []);
  if (error) return <div className="deals"><div className="empty"><h3>Health is unavailable</h3><p>{error}</p></div></div>;
  if (!h) return <div className="deals"><h3>Loading…</h3></div>;

  const C = 2 * Math.PI * 80;
  let acc = 0;
  const segs = h.buckets.flatMap((b) => [[b.spent, COLORS[b.bucket][0]], [Math.max(0, b.allocated - b.spent), COLORS[b.bucket][1]]] as [number, string][]);
  const donut = segs.map(([v, color]) => { const len = (v / h.totalCredits) * C; const o = { color, dash: `${Math.max(0, len - 1.5)} ${C}`, offset: -acc }; acc += len; return o; });
  const spentPct = h.spent / h.totalCredits;
  const elapsed = h.dayOfPeriod / h.daysInPeriod;
  const rows = h.perf[group];
  const max = Math.max(0.0001, ...rows.map((r) => r.dealsPer1k));
  const monthName = new Date(h.period + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (
    <>
      <div className="health-head"><div><h1>Discovery health</h1><div style={{ color: 'var(--color-neutral-700)', marginTop: 6 }}>{monthName} · day {h.dayOfPeriod} of {h.daysInPeriod}</div></div></div>
      <div className="health-grid">
        <section className="health-col" aria-label="Credit budget">
          <h6 style={{ margin: 0 }}>Credit budget</h6>
          <div style={{ display: 'flex', gap: 28, alignItems: 'center', flexWrap: 'wrap' }}>
            <svg width="200" height="200" viewBox="0 0 200 200" style={{ flex: 'none' }} role="img" aria-label={`${pct(spentPct)} of credits spent`}>
              <circle cx="100" cy="100" r="80" fill="none" stroke="var(--color-neutral-200)" strokeWidth="28" />
              <g transform="rotate(-90 100 100)">{donut.map((s, i) => <circle key={i} cx="100" cy="100" r="80" fill="none" stroke={s.color} strokeWidth="28" strokeDasharray={s.dash} strokeDashoffset={s.offset} />)}</g>
              <text x="100" y="98" textAnchor="middle" fontSize="30" fontWeight="800" fill="var(--color-text)" fontFamily="Archivo">{pct(spentPct)}</text>
              <text x="100" y="120" textAnchor="middle" fontSize="12" fill="var(--color-neutral-700)" fontFamily="Archivo">spent</text>
            </svg>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 28, fontWeight: 800, lineHeight: 1 }}>{num(h.spent)}</span>
              <span className="small" style={{ fontSize: 13 }}>of {num(h.totalCredits)} credits</span>
              <span style={{ fontSize: 13, marginTop: 8, fontWeight: 600, color: h.projectedRunOut ? 'var(--color-accent-700)' : 'var(--color-neutral-800)' }}>
                {h.projectedRunOut
                  ? `Pacing ahead: ${pct(elapsed)} of month elapsed. At this rate the budget runs out around ${new Date(h.projectedRunOut).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}.`
                  : `On pace: ${pct(elapsed)} of month elapsed, ${pct(spentPct)} spent.`}
              </span>
            </div>
          </div>
          <div>
            {h.buckets.map((b) => (
              <div className="budget-row" key={b.bucket}>
                <span style={{ width: 12, height: 12, background: COLORS[b.bucket][0] }} />
                <span><strong>{b.name}</strong> <span style={{ color: 'var(--color-neutral-700)' }}>· {pct(b.share)}</span></span>
                <span style={{ whiteSpace: 'nowrap' }}><strong>{num(b.spent)}</strong> <span style={{ color: 'var(--color-neutral-700)' }}>/ {num(b.allocated)} · {num(Math.max(0, b.allocated - b.spent))} left</span></span>
              </div>
            ))}
            <div className="small" style={{ paddingTop: 8 }}>Solid: spent · Tint: remaining · recovery is capped and can't draw on discovery</div>
          </div>
          {h.reallocations.length > 0 && (
            <div>
              <h6 style={{ margin: '8px 0' }}>Reallocations</h6>
              <div className="log">{h.reallocations.slice(0, 6).map((r, i) => <div key={i}><strong>{h.buckets.find((b) => b.bucket === r.bucket)?.name ?? r.bucket}</strong> {pct(r.from)} → {pct(r.to)}<div className="small">{r.reason}</div></div>)}</div>
            </div>
          )}
        </section>

        <section className="health-col" aria-label="Performance">
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <h6 style={{ margin: 0 }}>Performance</h6>
            <div className="seg" role="radiogroup" aria-label="Group by" style={{ marginLeft: 'auto' }}>
              {GROUPS.map((g) => <label className="seg-opt" key={g.id}><input type="radio" name="grp" checked={g.id === group} onChange={() => setGroup(g.id)} />{g.label}</label>)}
            </div>
          </div>
          <div className="perf" role="table">
            <div className="th" role="columnheader">{GROUPS.find((g) => g.id === group)!.label}</div>
            <div className="th num" role="columnheader">Searches</div>
            <div className="th num" role="columnheader">Credits</div>
            <div className="th num" role="columnheader" title="Empty responses are coverage signals, not proof of no flights">Empty / err</div>
            <div className="th num" role="columnheader">Deals</div>
            <div className="th" role="columnheader">Deals per 1k credits</div>
            {rows.map((r) => {
              const color = r.dealsPer1k < 5 ? 'var(--color-accent-700)' : 'var(--color-text)';
              return (
                <div style={{ display: 'contents' }} role="row" key={r.name}>
                  <div style={{ fontWeight: 600 }}>{r.name}</div>
                  <div className="num">{num(r.searches)}</div>
                  <div className="num">{num(r.credits)}</div>
                  <div className="num">{num(r.empty)} / {num(r.errors)}</div>
                  <div className="num">{r.deals.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}</div>
                  <div><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span style={{ width: 44, fontWeight: 800, color }}>{r.dealsPer1k.toFixed(1)}</span><div style={{ flex: 1, height: 8, background: 'var(--color-neutral-200)', maxWidth: 160 }}><div style={{ height: '100%', width: `${Math.round((r.dealsPer1k / max) * 100)}%`, background: color }} /></div></div></div>
                </div>
              );
            })}
          </div>
          {!rows.length && <p className="small">No searches yet this period.</p>}
        </section>
      </div>

      <section className="px" style={{ paddingTop: 32, paddingBottom: 48, display: 'flex', flexDirection: 'column', gap: 16 }} aria-label="Coverage gaps">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}><h6 style={{ margin: 0 }}>Coverage gaps</h6><span className="small" style={{ fontSize: 13 }}>Combinations returning empty results repeatedly in the last 14 days. Empty means our source had nothing, not that no flights exist.</span></div>
        {h.gaps.length === 0 ? <p className="small">No persistent gaps.</p> : (
          <div className="gaps">
            {h.gaps.map((g) => (
              <div className="gap" key={g.key}>
                <span className={g.status === 'paused' ? 'tag tag-neutral' : 'tag tag-accent'} style={{ alignSelf: 'flex-start' }}>{g.streak} empty runs · {g.status}</span>
                <div style={{ fontSize: 17, fontWeight: 800 }}>{g.airport} → {g.region.replace('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())}</div>
                <div className="small" style={{ fontSize: 13 }}>{g.provider} · {g.windows.length >= 5 ? 'all windows' : `${g.windows.join(', ')} months`}</div>
                <div className="small">Last result: {g.lastOk ? new Date(g.lastOk).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : 'never'}</div>
                <div className="small">{g.evidence}</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-accent)' }}>{g.action}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
