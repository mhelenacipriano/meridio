import { useEffect, useState } from 'react';
import type { BookingOffer, BookingResponse, ComparisonOut, DealCard, StrategyResult, TicketBooking } from '../../shared/types';
import { bookingSearchCount, bookingsOf } from '../../shared/bookings';
import { dateRange } from '../../shared/dates';
import { Chevron } from '../ui';
import { api, type Recheck } from '../client';
import { ago, brl, dur, flightsLink, longDate } from '../format';
import { isSaved, toggleSaved } from './Saved';

const KIND = { conventional: 'Conventional', gateway_onward: 'Cheap gateway + onward', positioning: 'Domestic positioning', positioning_gateway: 'Positioning + gateway' } as const;
const gap = (min: number) => (min ? `${min > 0 ? '+' : '−'}${dur(Math.abs(min))}` : 'same time');

/** One route as a line of the comparison, with its flights, costs and risks underneath. */
function Strategy({ s, comp, open, onToggle }: { s: StrategyResult; comp: ComparisonOut; open: boolean; onToggle: () => void }) {
  const conv = comp.strategies.find((x) => x.kind === 'conventional');
  const baseline = !conv || s.kind === 'conventional';
  const book = useBooking(s, comp);
  const [allRisks, setAllRisks] = useState(false);
  const items: React.ReactNode[] = [];
  s.legs.forEach((l, i) => {
    items.push(
      <div className="leg" key={`l${i}`}>
        <div className="leg-main">{l.from} <span>{l.departTime}</span> → {l.to} <span>{l.arriveTime}</span></div>
        <div className="small">{l.flightNumber.startsWith(l.carrier) ? l.flightNumber : `${l.carrier} ${l.flightNumber}`} · {dur(l.durationMin)}{s.separateTickets ? ` · Ticket ${l.ticket}` : ''} · via {l.provider}</div>
      </div>,
    );
    const c = s.connections[i];
    if (c) {
      items.push(
        <div className="conn" data-self={c.selfTransfer} key={`c${i}`}>
          <strong>{c.selfTransfer ? (c.overnight ? `Overnight self-transfer · ${c.at}` : `${dur(c.minutes)} self-transfer · ${c.at}`) : `${dur(c.minutes)} connection · ${c.at}`}</strong>
          <span>{c.note}</span>
        </div>,
      );
    }
  });
  // Deals checked earlier may still carry an empty bag line.
  const cashCosts = s.costs.filter((c) => c.cash && !(c.kind === 'baggage' && !c.amount));
  const risk = s.costs.find((c) => !c.cash);
  const body = `route-${s.letter.replace(/\W/g, '')}`;
  return (
    <li className="route" data-best={s.best} data-open={open}>
      <button className="route-row" aria-expanded={open} aria-controls={body} onClick={onToggle}>
        <span className="route-name">
          <span className="route-letter">{s.letter}</span>
          <span><strong>{s.title}</strong><span className="meta">{KIND[s.kind]} · {s.path}</span></span>
        </span>
        <span className="route-tickets">
          {s.separateTickets ? <span className="warn">Separate tickets · self-transfer</span> : <span>One ticket</span>}
          <span className="meta">{s.risk} risk</span>
        </span>
        <span className="route-time">{dur(s.doorToDoorMin)}<span className="meta">{baseline ? 'door to door' : gap(s.doorToDoorMin - conv!.doorToDoorMin)}</span></span>
        <span className="route-total">{brl(s.total)}</span>
        <span className="route-vs">
          {baseline ? <span className="meta">Baseline</span>
            : s.savingsVsConventional > 0 ? <span className="saving saving-under" data-deal={s.best}>Save {brl(s.savingsVsConventional)}</span>
              : <span className="meta">{s.savingsVsConventional ? `${brl(-s.savingsVsConventional)} more` : 'same price'}</span>}
          {s.best && <span className="meta">best value</span>}
        </span>
        <span className="route-go"><Chevron up={open} /></span>
      </button>
      {/* Kept in the page while closed, so offers already fetched aren't asked for twice. */}
      <div className="route-body" id={body} hidden={!open}>
        <div className="route-cols">
          <section>
            <h3>{comp.returnDate ? 'Outbound flights' : 'Leg by leg'}</h3>
            {items}
            {comp.returnDate && (
              <div className="leg-return">
                <strong>Return: {longDate(comp.returnDate)}{s.separateTickets ? ' (dates per ticket below)' : ''}</strong>
                <span>The price is for the round trip. “Where to book” shows the matching return flight; on Google Flights you pick it after the outbound.</span>
              </div>
            )}
          </section>
          <section>
            <h3>Cost{comp.passengers > 1 ? ` · ${comp.passengers} travellers` : ''}</h3>
            {cashCosts.map((c) => (
              <div className="cost" key={c.kind}><span>{c.label} <span className="small">{c.note}</span></span><span>{brl(c.amount)}</span></div>
            ))}
            <div className="cost-total"><span>Total</span><span>{brl(s.total)}</span></div>
            {risk && <div className="cost" data-cash="false"><span>{risk.label} <span className="small">{risk.note}</span></span><span>{brl(risk.amount)}</span></div>}
            <BookStart s={s} comp={comp} {...book} />
            <div className="gf-links">
              <span className="small">Or search Google Flights yourself:</span>
              {bookingsOf(s, comp).map((b) => (
                <a key={b.ticket} href={flightsLink(b)} target="_blank" rel="noreferrer">
                  {s.separateTickets ? `Ticket ${b.ticket}: ${b.from} → ${b.to}` : `${b.from} → ${b.to}`} · {dateRange(b.departDate, b.returnDate)}{b.returnDate ? ', round trip' : ', one way'} ↗
                </a>
              ))}
            </div>
          </section>
          <section>
            {s.separateTickets ? (
              <div className="risks" data-all={allRisks}>
                <h3 className="warn">What you take on</h3>
                {s.risks.map((r, i) => <p key={i}><strong>{r.title}</strong> {r.detail}</p>)}
                {s.risks.length > 1 && <button className="linkbtn risks-more" aria-expanded={allRisks} onClick={() => setAllRisks(!allRisks)}>{allRisks ? 'Show fewer' : `${s.risks.length - 1} more`}</button>}
              </div>
            ) : (
              <div>
                <h3>One ticket, fully protected</h3>
                <p><strong>Delays:</strong> if a leg is late, the airline rebooks you at no cost.</p>
                <p><strong>Bags:</strong> not included. One you add is checked through to {comp.destination.city}.</p>
              </div>
            )}
          </section>
        </div>
        {book.state.kind === 'done' && (
          <div className="book">
            <h3>Where to book</h3>
            {book.state.tickets.map((t, i) => <TicketOffers key={t.ticket} t={t} separate={s.separateTickets} primary={i === 0} />)}
            <span className="small">Fare for {comp.passengers > 1 ? `${comp.passengers} travellers` : 'one traveller'}. Bags not included. Prices can change until you pay.</span>
          </div>
        )}
      </div>
    </li>
  );
}

type BookState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'done'; tickets: TicketBooking[] };

/** Live offers from the airline and agencies for this strategy's tickets, each linking to a pre-filled booking page. */
function useBooking(s: StrategyResult, comp: ComparisonOut) {
  const [state, setState] = useState<BookState>({ kind: 'idle' });
  const load = () => {
    setState({ kind: 'loading' });
    api.booking(comp.dealId, s.kind).then(
      (r: BookingResponse) => setState(r.state === 'ok' ? { kind: 'done', tickets: r.tickets } : { kind: 'failed', message: r.message }),
      () => setState({ kind: 'failed', message: 'Something went wrong. Try again, or use Google Flights below.' }),
    );
  };
  return { state, load };
}

function BookStart({ s, comp, state, load }: { s: StrategyResult; comp: ComparisonOut } & ReturnType<typeof useBooking>) {
  if (state.kind === 'done') return null;
  const busy = state.kind === 'loading';
  return (
    <div className="book-start">
      <button className={s.best ? 'btn btn-primary' : 'btn btn-secondary'} onClick={load} disabled={busy} aria-busy={busy}>
        {busy ? 'Asking the airline and agencies…' : s.separateTickets ? `Where to book these ${s.tickets} tickets` : 'Where to book'}
      </button>
      <span className="small" role={state.kind === 'failed' ? 'alert' : undefined}>
        {state.kind === 'failed' ? state.message
          : busy ? 'This can take up to a minute.'
            : `Live prices from the airline and agencies, each with a link to book. Uses up to ${bookingSearchCount(s, !!comp.returnDate)} searches.`}
      </span>
    </div>
  );
}

const PART = { together: null, departing: 'Outbound only', returning: 'Return only' } as const;

function TicketOffers({ t, separate, primary }: { t: TicketBooking; separate: boolean; primary: boolean }) {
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
              <BookLink o={o} first={primary && i === 0} />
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
  // The routes the visitor opened or closed; until then the best one is open.
  const [opened, setOpened] = useState<Record<string, boolean>>({});

  const load = () => api.deal(id).then(setData).catch((e) => setError(String(e.message ?? e)));
  useEffect(() => { load(); }, [id]);

  if (error) return <div className="section"><div className="quiet"><h2>We couldn't open this deal</h2><p>{error}</p><a className="btn btn-secondary" href="#/">Back to deals</a></div></div>;
  if (!data) return <Placeholder />;
  const { card, comparison: comp } = data;
  const best = comp.strategies.find((s) => s.best);

  const recheck = async () => {
    setChecking(true);
    try { const r = await api.recheck(id); setCheck(r); if (r.state !== 'unavailable') await load(); } catch (e) { setError(String((e as Error).message)); } finally { setChecking(false); }
  };

  const selfTransfer = best?.connections.filter((c) => c.selfTransfer).map((c) => (c.airportChange ? `Airport change ${c.airportChange}` : `Same airport at ${c.at}`) + `, ${c.overnight ? 'overnight' : dur(c.minutes)} buffer`).join('; ');
  return (
    <>
      <div className="trip-head">
        <div className="trip-title">
          <a href="#/" className="back">← Deals</a>
          <h1>{card.city}</h1>
          <p className="trip-place">{card.country} · {card.code}</p>
          {best && (
            <>
              <p className="standfirst">{comp.recommendation}</p>
              <p className="meta">Our pick: option {best.letter}. {best.separateTickets ? `${selfTransfer}. Read the self-transfer risks before booking.` : 'One ticket. Delays and missed connections are the airline’s problem, not yours.'}</p>
            </>
          )}
        </div>
        <div className="trip-facts">
          <dl>
            <div><dt>Outbound</dt><dd>{longDate(comp.departDate)}</dd></div>
            {comp.returnDate && <div><dt>Return</dt><dd>{longDate(comp.returnDate)}</dd></div>}
            <div><dt>Travellers</dt><dd>{comp.passengers} adult{comp.passengers > 1 ? 's' : ''}</dd></div>
            <div><dt>Bags</dt><dd>Not included</dd></div>
            <div><dt>Prices checked</dt><dd>{ago(comp.checkedAt)}</dd></div>
          </dl>
          <div className="row">
            <button className="btn btn-secondary" onClick={recheck} disabled={checking} aria-busy={checking}>{checking ? 'Checking prices…' : 'Check current price'}</button>
            <button className="linkbtn" aria-pressed={saved} onClick={() => setSaved(toggleSaved(id))}>{saved ? 'Saved ✓' : 'Save deal'}</button>
          </div>
        </div>
      </div>

      {check && <RecheckResult r={check} />}
      {data.status === 'expired' && !check && <div className="section"><div className="notice">This deal has expired. Prices below are from the last check.</div></div>}

      <div className="section">
        <div className="routes">
          <div className="route-head" aria-hidden>
            <span>Route</span><span>Tickets</span><span>Door to door</span><span className="route-total">Total</span><span className="route-vs">{comp.strategies.some((s) => s.kind === 'conventional') ? `Against ${comp.strategies.find((s) => s.kind === 'conventional')!.letter}` : ''}</span><span />
          </div>
          <ul>
            {comp.strategies.map((s) => {
              const open = opened[s.letter] ?? s.best;
              return <Strategy key={s.letter + s.path} s={s} comp={comp} open={open} onToggle={() => setOpened({ ...opened, [s.letter]: !open })} />;
            })}
          </ul>
        </div>
      </div>
    </>
  );
}

function Placeholder() {
  const bar = (width: string, height = 12) => <i className="sk" style={{ width, height }} />;
  return (
    <div className="section" role="status">
      <span className="sr-only">Loading…</span>
      <div aria-hidden>{bar('260px', 56)}</div>
      <div aria-hidden>{[1, 2, 3].map((k) => <div className="sk-row" key={k}>{bar('60%', 20)}{bar('70%')}{bar('40%')}{bar('65%', 22)}{bar('70%', 16)}</div>)}</div>
    </div>
  );
}

function RecheckResult({ r }: { r: Recheck }) {
  return (
    <div className="section" role="status">
      {r.state === 'unchanged' && <div className="notice">Price confirmed just now: {brl(r.price)}.</div>}
      {r.state === 'unavailable' && <div className="notice">{r.message}</div>}
      {r.state === 'price_changed' && (
        <div className="quiet">
          <h2>{r.route} is now {brl(r.after)}</h2>
          <div className="changed">
            <s className="was"><span className="sr-only">before </span>{brl(r.before)}</s>
            <span className="price">{brl(r.after)}</span>
            <span>{brl(Math.abs(r.after - r.before))} {r.after > r.before ? 'more' : 'less'}</span>
          </div>
          <p>{r.after < r.typical ? `Still ${brl(r.typical - r.after)} below the typical ${brl(r.typical)} for this route.` : `Now at or above the typical ${brl(r.typical)} for this route.`}</p>
          <a className="btn btn-secondary" href="#/">See similar deals</a>
        </div>
      )}
      {r.state === 'expired' && (
        <div className="expired">
          <h2>This deal has expired</h2>
          <p>The {brl(r.before)} fare is no longer offered. Here are the closest alternatives we have right now.</p>
          {r.alternatives.map((a) => (
            <a className="alt" key={a.id} href={`#/deal/${a.id}`}><span><strong>{a.name}</strong><span className="meta">{a.route}</span></span><span className={a.tag === 'Self-transfer' ? 'warn' : 'meta'}>{a.tag}</span><span className="price">{brl(a.price)}</span></a>
          ))}
          {!r.alternatives.length && <p>No close alternatives right now.</p>}
        </div>
      )}
    </div>
  );
}
