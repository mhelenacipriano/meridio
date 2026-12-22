import { useEffect, useState } from 'react';
import type { BookingOffer, BookingResponse, ComparisonOut, DealCard, StrategyResult, TicketBooking } from '../../shared/types';
import { bookingSearchCount, bookingsOf } from '../../shared/bookings';
import { dateRange } from '../../shared/dates';
import { api, type Recheck } from '../client';
import { ago, brl, dur, flightsLink, longDate } from '../format';
import { isSaved, toggleSaved } from './Saved';

const RISK_COLOR = { Low: 'var(--color-neutral-800)', Medium: 'var(--color-accent-600)', High: 'var(--color-accent-700)' } as const;
const RISK_N = { Low: 1, Medium: 2, High: 3 } as const;
const KIND = { conventional: 'Conventional', gateway_onward: 'Cheap gateway + onward', positioning: 'Domestic positioning', positioning_gateway: 'Positioning + gateway' } as const;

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
  // Deals checked earlier may still carry an empty bag line.
  const cashCosts = s.costs.filter((c) => c.cash && !(c.kind === 'baggage' && !c.amount));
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
      <div className="sec">
        <span className="sec-label">{comp.returnDate ? 'Outbound flights' : 'Leg by leg'}</span>
        {items}
        {comp.returnDate && (
          <div className="leg-return">
            <strong>Return: {longDate(comp.returnDate)}{s.separateTickets ? ' (dates per ticket below)' : ''}</strong>
            <span>The price is for the round trip. “Where to book” below shows the matching return flight; on Google Flights you pick it after the outbound.</span>
          </div>
        )}
      </div>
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
            <div><strong>Bags:</strong> not included. One you add is checked through to {comp.destination.city}.</div>
          </div>
        )}
      </div>
      <div className="cta">
        <WhereToBook s={s} comp={comp} />
        <div className="gf-links">
          <span className="small">Or search Google Flights yourself:</span>
          {bookingsOf(s, comp).map((b) => (
            <a key={b.ticket} href={flightsLink(b)} target="_blank" rel="noreferrer">
              {s.separateTickets ? `Ticket ${b.ticket}: ${b.from} → ${b.to}` : `${b.from} → ${b.to}`} · {dateRange(b.departDate, b.returnDate)}{b.returnDate ? ', round trip' : ', one way'} ↗
            </a>
          ))}
        </div>
      </div>
    </article>
  );
}

type BookState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'done'; tickets: TicketBooking[] };

/** Live offers from the airline and agencies for this strategy's tickets, each linking to a pre-filled booking page. */
function WhereToBook({ s, comp }: { s: StrategyResult; comp: ComparisonOut }) {
  const [st, setSt] = useState<BookState>({ kind: 'idle' });
  const load = () => {
    setSt({ kind: 'loading' });
    api.booking(comp.dealId, s.kind).then(
      (r: BookingResponse) => setSt(r.state === 'ok' ? { kind: 'done', tickets: r.tickets } : { kind: 'failed', message: r.message }),
      () => setSt({ kind: 'failed', message: 'Something went wrong. Try again, or use Google Flights below.' }),
    );
  };
  if (st.kind === 'done') {
    return (
      <div className="book">
        <span className="sec-label">Where to book</span>
        {st.tickets.map((t) => <TicketOffers key={t.ticket} t={t} separate={s.separateTickets} />)}
        <span className="small">Seller prices are the fare for {comp.passengers > 1 ? `${comp.passengers} travellers` : 'one traveller'}; bag fees may be extra (our total above includes them). Prices can change until you pay.</span>
      </div>
    );
  }
  const busy = st.kind === 'loading';
  return (
    <div className="book-start">
      <button className={s.best ? 'btn btn-primary' : 'btn btn-secondary'} onClick={load} disabled={busy} aria-busy={busy}>
        {busy ? 'Asking the airline and agencies…' : s.separateTickets ? `Where to book these ${s.tickets} tickets` : 'Where to book'}
      </button>
      <span className="small" role={st.kind === 'failed' ? 'alert' : undefined}>
        {st.kind === 'failed' ? st.message
          : busy ? 'This can take up to a minute.'
            : `Live prices from the airline and agencies, each with a link to book. Uses up to ${bookingSearchCount(s, !!comp.returnDate)} searches.`}
      </span>
    </div>
  );
}

const PART = { together: null, departing: 'Outbound only', returning: 'Return only' } as const;

function TicketOffers({ t, separate }: { t: TicketBooking; separate: boolean }) {
  return (
    <section className="book-ticket" aria-label={`Ticket ${t.ticket}`}>
      {separate && <h4>Ticket {t.ticket}: {t.from} → {t.to} · {dateRange(t.departDate, t.returnDate)}</h4>}
      {t.returnLegs.length > 0 && (
        <div className="book-return">
          <strong>Return flight{t.returnDate ? ` · ${longDate(t.returnDate)}` : ''}</strong>
          {t.returnLegs.map((l, i) => (
            <span key={i}>{l.from} {l.departTime} → {l.to} {l.arriveTime} · {l.flightNumber.startsWith(l.carrier) ? l.flightNumber : `${l.carrier} ${l.flightNumber}`} · {dur(l.durationMin)}</span>
          ))}
        </div>
      )}
      {t.message && <div className="notice">{t.message}</div>}
      {t.offers.length > 0 && (
        <ul className="offers">
          {t.offers.map((o, i) => (
            <li className="offer" key={i}>
              <div className="offer-who">
                <strong>{o.seller}</strong>
                <span className="small">{[o.airline ? 'Airline' : 'Travel agency', PART[o.part], o.title].filter(Boolean).join(' · ')}</span>
              </div>
              <span className="offer-price">{brl(o.price)}</span>
              <BookLink o={o} first={i === 0} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Opens the seller's page with the itinerary filled in. Google's booking links need a form POST. */
function BookLink({ o, first }: { o: BookingOffer; first: boolean }) {
  const cls = first ? 'btn btn-primary' : 'btn btn-secondary';
  if (!o.request) return <span className="small">Book on their site or by phone</span>;
  if (!o.request.postData) return <a className={cls} href={o.request.url} target="_blank" rel="noreferrer">Book with {o.seller} ↗</a>;
  return (
    <form method="post" action={o.request.url} target="_blank" rel="noreferrer">
      {[...new URLSearchParams(o.request.postData)].map(([k, v], i) => <input key={i} type="hidden" name={k} value={v} />)}
      <button className={cls} type="submit">Book with {o.seller} ↗</button>
    </form>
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
            <span>Bags not included</span>
            <span style={{ color: 'var(--color-neutral-700)' }}>Prices checked {ago(comp.checkedAt)}</span>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn btn-secondary" onClick={recheck} disabled={checking} aria-busy={checking}>{checking ? 'Checking prices…' : 'Check current price'}</button>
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
