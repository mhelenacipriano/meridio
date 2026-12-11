import { useEffect, useState } from 'react';
import type { ComparisonOut, DealCard, StrategyResult } from '../../shared/types';
import { api, type Recheck } from '../client';
import { ago, brl, dur, longDate } from '../format';
import { isSaved, toggleSaved } from './Saved';

const RISK_COLOR = { Low: 'var(--color-neutral-800)', Medium: 'var(--color-accent-600)', High: 'var(--color-accent-700)' } as const;
const RISK_N = { Low: 1, Medium: 2, High: 3 } as const;
const KIND = { conventional: 'Conventional', gateway_onward: 'Cheap gateway + onward', positioning: 'Domestic positioning', positioning_gateway: 'Positioning + gateway' } as const;

/** Google Flights search for one ticket, so the user can book it themselves. */
function flightsLink(from: string, to: string, date: string) {
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from ${from} to ${to} on ${date} one way`)}`;
}

function Strategy({ s, comp }: { s: StrategyResult; comp: ComparisonOut }) {
  const baseline = !comp.strategies.some((x) => x.kind === 'conventional') || s.kind === 'conventional';
  const items: React.ReactNode[] = [];
  s.legs.forEach((l, i) => {
    items.push(
      <div className="leg" key={`l${i}`}>
        <div className="leg-rail"><span className="leg-dot" /><span className="leg-line" /></div>
        <div className="leg-body">
          <div className="leg-main">{l.from} <span>{l.departTime}</span> → {l.to} <span>{l.arriveTime}</span></div>
          <div className="small">{l.flightNumber.startsWith(l.carrier) ? l.flightNumber : `${l.carrier} ${l.flightNumber}`} · {dur(l.durationMin)}{s.separateTickets ? ` · Ticket ${l.ticket}` : ''} · via {l.provider}</div>
        </div>
      </div>,
    );
    const c = s.connections[i];
    if (c) {
      items.push(
        <div className="leg" key={`c${i}`}>
          <div className="leg-rail"><span className="leg-dot" style={{ background: c.selfTransfer ? 'var(--color-accent)' : 'var(--color-neutral-400)' }} /><span className="leg-line" /></div>
          <div className="leg-body">
            <div className="conn" data-self={c.selfTransfer}>
              <strong>{c.selfTransfer ? (c.overnight ? `Overnight self-transfer · ${c.at}` : `${dur(c.minutes)} self-transfer · ${c.at}`) : `${dur(c.minutes)} connection · ${c.at}`}</strong>
              <span>{c.note}</span>
            </div>
          </div>
        </div>,
      );
    }
  });
  const cashCosts = s.costs.filter((c) => c.cash);
  const risk = s.costs.find((c) => !c.cash);
  return (
    <article className="strat" data-best={s.best} aria-label={`Option ${s.letter}: ${s.title}`}>
      <div className="strat-head">
        <div className="strat-kind"><span>{s.letter} · {KIND[s.kind]}</span><span>{s.best ? 'Best value' : ''}</span></div>
        <div className="strat-title">{s.title}</div>
        <div className="strat-path">{s.path}</div>
        {s.separateTickets && <span className="sep-label" style={{ alignSelf: 'flex-start' }}>Separate tickets · self-transfer</span>}
      </div>
      <div className="sec" style={{ gap: 4 }}>
        <span className="total">{brl(s.total)}</span>
        <span className="savings" style={{ color: baseline ? 'var(--color-neutral-700)' : s.savingsVsConventional > 0 ? 'var(--color-accent-700)' : 'var(--color-neutral-700)' }}>
          {baseline ? 'Baseline' : s.savingsVsConventional > 0 ? `Save ${brl(s.savingsVsConventional)} · −${Math.round(s.savingsPct * 100)}% vs A` : `${brl(-s.savingsVsConventional)} more than A`}
        </span>
      </div>
      <div className="two">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}><span className="small">Door to door</span><span style={{ fontSize: 20, fontWeight: 800 }}>{dur(s.doorToDoorMin)}</span></div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><span className="small">Risk</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="meter" aria-hidden>{[1, 2, 3].map((i) => <span key={i} style={i <= RISK_N[s.risk] ? { background: RISK_COLOR[s.risk] } : undefined} />)}</div>
            <span style={{ fontSize: 15, fontWeight: 800, color: RISK_COLOR[s.risk] }}>{s.risk}</span>
          </div>
        </div>
      </div>
      <div className="sec"><span className="sec-label">Leg by leg{comp.returnDate ? ' (outbound; the return mirrors it)' : ''}</span>{items}</div>
      <div className="sec">
        <span className="sec-label" style={{ marginBottom: 8 }}>Cost breakdown{comp.passengers > 1 ? ` · ${comp.passengers} travellers` : ''}</span>
        {cashCosts.map((c) => (
          <div className="cost" key={c.kind}><span><span>{c.label}</span> <span className="small">{c.note}</span></span><span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{brl(c.amount)}</span></div>
        ))}
        <div className="cost-total"><span>Total</span><span>{brl(s.total)}</span></div>
        {risk && <div className="cost" data-cash="false" style={{ borderBottom: 0 }}><span>{risk.label} <span className="small">{risk.note}</span></span><span>{brl(risk.amount)}</span></div>}
      </div>
      <div style={{ padding: '20px 24px' }}>
        {s.separateTickets ? (
          <div className="panel" data-self="true">
            <div className="panel-title">Separate tickets: what you take on</div>
            {s.risks.map((r, i) => <div key={i}><strong>{r.title}</strong> {r.detail}</div>)}
          </div>
        ) : (
          <div className="panel">
            <div className="panel-title">One ticket, fully protected</div>
            <div><strong>Delays:</strong> if a leg is late, the airline rebooks you at no cost.</div>
            <div><strong>Bags:</strong> checked once, collected at {comp.destination.city}.</div>
          </div>
        )}
      </div>
      <div className="cta">
        {s.separateTickets
          ? s.legs.filter((l, i, a) => a.findIndex((x) => x.ticket === l.ticket) === i).map((l) => {
            const last = [...s.legs].reverse().find((x) => x.ticket === l.ticket)!;
            return <a key={l.ticket} className={s.best ? 'btn btn-primary' : 'btn btn-secondary'} style={{ marginTop: 8 }} href={flightsLink(l.from, last.to, comp.departDate)} target="_blank" rel="noreferrer">Find ticket {l.ticket}: {l.from} → {last.to} ↗</a>;
          })
          : <a className={s.best ? 'btn btn-primary' : 'btn btn-secondary'} href={flightsLink(s.legs[0].from, s.legs[s.legs.length - 1].to, comp.departDate)} target="_blank" rel="noreferrer">Find on Google Flights ↗</a>}
      </div>
    </article>
  );
}

export function DealScreen({ id }: { id: string }) {
  const [data, setData] = useState<{ card: DealCard; comparison: ComparisonOut; status: 'live' | 'expired' } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<Recheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [saved, setSaved] = useState(() => isSaved(id));

  const load = () => api.deal(id).then(setData).catch((e) => setError(String(e.message ?? e)));
  useEffect(() => { load(); }, [id]);

  if (error) return <div className="deals"><div className="empty"><h3>We couldn't open this deal</h3><p>{error}</p><a href="#/">← Back to deals</a></div></div>;
  if (!data) return <div className="deals"><h3>Loading…</h3></div>;
  const { card, comparison: comp } = data;
  const best = comp.strategies.find((s) => s.best);

  const recheck = async () => {
    setChecking(true);
    try { const r = await api.recheck(id); setCheck(r); if (r.state !== 'unavailable') await load(); } catch (e) { setError(String((e as Error).message)); } finally { setChecking(false); }
  };

  return (
    <>
      <div className="detail-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <a href="#/" className="back">← Deals</a>
          <h1>{card.city}</h1>
          <div style={{ fontSize: 16, color: 'var(--color-neutral-700)' }}>{card.country} · {card.code}</div>
          <div className="detail-facts">
            <span><strong>{longDate(comp.departDate)}</strong> outbound</span>
            {comp.returnDate && <span><strong>{longDate(comp.returnDate)}</strong> return</span>}
            <span>{comp.passengers} adult{comp.passengers > 1 ? 's' : ''}</span>
            <span>{comp.checkedBags ? `${comp.checkedBags} checked bag${comp.checkedBags > 1 ? 's' : ''} (23 kg)` : 'Cabin bag only'}</span>
            <span style={{ color: 'var(--color-neutral-700)' }}>Prices checked {ago(comp.checkedAt)}</span>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn btn-secondary" onClick={recheck} disabled={checking}>{checking ? 'Checking prices…' : 'Check current price'}</button>
            <button className="btn btn-ghost" aria-pressed={saved} onClick={() => setSaved(toggleSaved(id))}>{saved ? 'Saved ✓' : 'Save deal'}</button>
          </div>
        </div>
        {best && (
          <div className="pick">
            <span className="card-kicker" style={{ fontWeight: 800 }}>Our pick · Option {best.letter}</span>
            <div className="pick-title">{comp.recommendation}</div>
            <div className="small" style={{ fontSize: 13 }}>
              {best.separateTickets
                ? `${best.connections.filter((c) => c.selfTransfer).map((c) => (c.airportChange ? `Airport change ${c.airportChange}` : `Same airport at ${c.at}`) + `, ${c.overnight ? 'overnight' : dur(c.minutes)} buffer`).join('; ')}. Read the self-transfer risks before booking.`
                : 'One ticket. Delays and missed connections are the airline’s problem, not yours.'}
            </div>
          </div>
        )}
      </div>

      {check && <RecheckResult r={check} />}
      {data.status === 'expired' && !check && <div className="px" style={{ paddingTop: 24 }}><div className="notice">This deal has expired. Prices below are from the last check.</div></div>}

      <div className="strategies" style={{ ['--n' as string]: comp.strategies.length }}>
        {comp.strategies.map((s) => <Strategy key={s.letter + s.path} s={s} comp={comp} />)}
      </div>
    </>
  );
}

function RecheckResult({ r }: { r: Recheck }) {
  return (
    <div className="px" style={{ paddingTop: 32 }} role="status">
      {r.state === 'unchanged' && <div className="notice">Price confirmed just now: {brl(r.price)}.</div>}
      {r.state === 'unavailable' && <div className="notice">{r.message}</div>}
      {r.state === 'price_changed' && (
        <div className="state-card elev-lg">
          <span className="card-kicker" style={{ fontWeight: 800 }}>Price changed</span>
          <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1.2 }}>{r.route} is now {brl(r.after)}</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
            <s style={{ fontSize: 20, color: 'var(--color-neutral-600)' }}>{brl(r.before)}</s>
            <span style={{ fontSize: 36, fontWeight: 800, letterSpacing: '-0.02em' }}>{brl(r.after)}</span>
            <span className="tag tag-neutral">{r.after > r.before ? '+' : '−'}{brl(Math.abs(r.after - r.before))}</span>
          </div>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--color-neutral-700)' }}>
            {r.after < r.typical ? `Still ${Math.round((1 - r.after / r.typical) * 100)}% below the typical ${brl(r.typical)} for this route.` : `Now at or above the typical ${brl(r.typical)} for this route.`}
          </p>
          <div className="row"><a className="btn btn-secondary" href="#/">See similar deals</a></div>
        </div>
      )}
      {r.state === 'expired' && (
        <div style={{ border: '2px solid var(--color-text)', maxWidth: 720 }}>
          <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 8, borderBottom: '2px solid var(--color-divider)' }}>
            <h3 style={{ margin: 0 }}>This deal has expired</h3>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--color-neutral-700)' }}>The {brl(r.before)} fare is no longer offered. Here are the closest alternatives we have right now.</p>
          </div>
          {r.alternatives.map((a) => (
            <a className="alt" key={a.id} href={`#/deal/${a.id}`}><div><div style={{ fontWeight: 800 }}>{a.name}</div><div className="small">{a.route}</div></div><span className={a.tag === 'Self-transfer' ? 'tag tag-accent' : a.tag === 'Protected' ? 'tag tag-neutral' : 'tag tag-outline'}>{a.tag}</span><span style={{ fontSize: 20, fontWeight: 800 }}>{brl(a.price)}</span></a>
          ))}
          {!r.alternatives.length && <div className="alt"><span>No close alternatives right now.</span></div>}
        </div>
      )}
    </div>
  );
}
