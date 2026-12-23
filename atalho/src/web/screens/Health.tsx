import { useEffect, useState } from 'react';
import type { HealthResponse } from '../../shared/types';
import { api } from '../client';
import { num } from '../format';
import { locale, t, tx } from '../i18n';

const GROUPS = [{ id: 'airport', label: 'Airport' }, { id: 'region', label: 'Region' }, { id: 'provider', label: 'Provider' }, { id: 'window', label: 'Window' }] as const;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function Health() {
  const [h, setH] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState<(typeof GROUPS)[number]['id']>('airport');
  useEffect(() => { api.health().then(setH).catch((e) => setError(String(e.message ?? e))); }, []);
  if (error) return <div className="section"><div className="quiet"><h2>{t('Health is unavailable')}</h2><p>{tx(error)}</p></div></div>;
  if (!h) return <div className="section"><p role="status">{t('Loading…')}</p></div>;

  const spentPct = h.spent / h.totalCredits;
  const elapsed = h.dayOfPeriod / h.daysInPeriod;
  const rows = h.perf[group];
  const monthName = new Date(h.period + '-01T00:00:00Z').toLocaleDateString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (
    <>
      <header className="masthead masthead-page"><div><h1>{t('Discovery status')}</h1><p>{monthName} · {t('day {d} of {n}', { d: h.dayOfPeriod, n: h.daysInPeriod })}</p></div></header>

      <section className="section" aria-label={t('Credit budget')}>
        <h2>{t('Credit budget')}</h2>
        <dl className="figures">
          <div><dt>{t('Spent')}</dt><dd>{num(h.spent)}</dd></div>
          <div><dt>{t('Budget')}</dt><dd>{num(h.totalCredits)}</dd></div>
          <div><dt>{t('Left')}</dt><dd>{num(Math.max(0, h.totalCredits - h.spent))}</dd></div>
          <div><dt>{t('Share spent')}</dt><dd>{pct(spentPct)}</dd></div>
        </dl>
        <p className={h.projectedRunOut ? 'warn' : 'meta'}>
          {h.projectedRunOut
            ? t('Pacing ahead: {a} of month elapsed. At this rate the budget runs out around {date}.', { a: pct(elapsed), date: new Date(h.projectedRunOut).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) })
            : t('On pace: {a} of month elapsed, {b} spent.', { a: pct(elapsed), b: pct(spentPct) })}
        </p>
        <div className="table-scroll">
          <table className="data">
            <thead><tr><th>{t('Bucket')}</th><th>{t('Share')}</th><th>{t('Spent')}</th><th>{t('Allocated')}</th><th>{t('Left')}</th></tr></thead>
            <tbody>
              {h.buckets.map((b) => <tr key={b.bucket}><th scope="row">{tx(b.name)}</th><td>{pct(b.share)}</td><td>{num(b.spent)}</td><td>{num(b.allocated)}</td><td>{num(Math.max(0, b.allocated - b.spent))}</td></tr>)}
            </tbody>
          </table>
        </div>
        <p className="meta">{t("Gap recovery is capped and can't draw on discovery.")}</p>
        {h.reallocations.length > 0 && (
          <div className="log">
            <h3>{t('Reallocations')}</h3>
            {h.reallocations.slice(0, 6).map((r, i) => <div key={i}><strong>{tx(h.buckets.find((b) => b.bucket === r.bucket)?.name ?? r.bucket)}</strong> {pct(r.from)} → {pct(r.to)}<div className="small">{tx(r.reason)}</div></div>)}
          </div>
        )}
      </section>

      <section className="section" aria-label={t('Performance')}>
        <div className="list-head">
          <h2>{t('Performance')}</h2>
          <div className="seg" role="radiogroup" aria-label={t('Group by')}>
            {GROUPS.map((g) => <label className="seg-opt" key={g.id}><input type="radio" name="grp" checked={g.id === group} onChange={() => setGroup(g.id)} />{t(g.label)}</label>)}
          </div>
        </div>
        <div className="table-scroll">
          <table className="data">
            <thead><tr><th>{t(GROUPS.find((g) => g.id === group)!.label)}</th><th>{t('Searches')}</th><th>{t('Credits')}</th><th title={t('Empty responses are coverage signals, not proof of no flights')}>{t('Empty / err')}</th><th>{t('Deals')}</th><th>{t('Deals per 1k credits')}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <th scope="row">{tx(r.name)}</th>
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
        {!rows.length && <p className="meta">{t('No searches yet this period.')}</p>}
      </section>

      <section className="section" aria-label={t('Coverage gaps')}>
        <h2>{t('Coverage gaps')}</h2>
        <p className="meta">{t('Combinations returning empty results repeatedly in the last 14 days. Empty means our source had nothing, not that no flights exist.')}</p>
        {h.gaps.length === 0 ? <p className="meta">{t('No persistent gaps.')}</p> : (
          <div className="gaps">
            {h.gaps.map((g) => (
              <div className="gap" key={g.key}>
                <span className="warn">{t('{n} empty runs', { n: g.streak })} · {t(g.status)}</span>
                <strong>{g.airport} → {t(g.region.replace('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase()))}</strong>
                <span className="small">{g.provider} · {g.windows.length >= 5 ? t('all windows') : t('{n} months', { n: g.windows.join(', ') })}</span>
                <span className="small">{t('Last result:')} {g.lastOk ? new Date(g.lastOk).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) : t('never')}</span>
                <span className="small">{tx(g.evidence)}</span>
                <span>{tx(g.action)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
