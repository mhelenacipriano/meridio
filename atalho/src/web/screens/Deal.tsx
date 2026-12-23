import { useEffect, useState } from 'react';
import type { BookingOffer, BookingResponse, ComparisonOut, DealCard, StrategyResult, TicketBooking } from '../../shared/types';
import { bookingSearchCount, bookingsOf } from '../../shared/bookings';
import { Chevron } from '../ui';
import { api, type Recheck } from '../client';
import { ago, brl, dur, flightsLink, longDate } from '../format';
import { city, count, country, range, t, tx } from '../i18n';
import { isSaved, toggleSaved } from './Saved';

const KIND = { conventional: 'Conventional', gateway_onward: 'Cheap gateway + onward', positioning: 'Domestic positioning', positioning_gateway: 'Positioning + gateway' } as const;
const gap = (min: number) => (min ? `${min > 0 ? '+' : '−'}${dur(Math.abs(min))}` : t('same time'));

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
        <div className="small">{l.flightNumber.startsWith(l.carrier) ? l.flightNumber : `${l.carrier} ${l.flightNumber}`} · {dur(l.durationMin)}{s.separateTickets ? ` · ${t('Ticket {n}', { n: l.ticket })}` : ''} · via {l.provider}</div>
      </div>,
    );
    const c = s.connections[i];
    if (c) {
      items.push(
        <div className="conn" data-self={c.selfTransfer} key={`c${i}`}>
          <strong>{c.selfTransfer ? (c.overnight ? t('Overnight self-transfer · {at}', { at: c.at }) : t('{d} self-transfer · {at}', { d: dur(c.minutes), at: c.at })) : t('{d} connection · {at}', { d: dur(c.minutes), at: c.at })}</strong>
          <span>{tx(c.note)}</span>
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
          <span><strong>{tx(s.title)}</strong><span className="meta">{t(KIND[s.kind])} · {s.path}</span></span>
        </span>
        <span className="route-tickets">
          {s.separateTickets ? <span className="warn">{t('Separate tickets · self-transfer')}</span> : <span>{t('One ticket')}</span>}
          <span className="meta">{t(`${s.risk} risk`)}</span>
        </span>
        <span className="route-time">{dur(s.doorToDoorMin)}<span className="meta">{baseline ? t('door to door') : gap(s.doorToDoorMin - conv!.doorToDoorMin)}</span></span>
        <span className="route-total">{brl(s.total)}</span>
        <span className="route-vs">
          {baseline ? <span className="meta">{t('Baseline')}</span>
            : s.savingsVsConventional > 0 ? <span className="saving saving-under" data-red={s.best}>{t('Save {x}', { x: brl(s.savingsVsConventional) })}</span>
              : <span className="meta">{s.savingsVsConventional ? t('{x} more', { x: brl(-s.savingsVsConventional) }) : t('same price')}</span>}
          {s.best && <span className="meta">{t('best value')}</span>}
        </span>
        <span className="route-go"><Chevron up={open} /></span>
      </button>
      {/* Kept in the page while closed, so offers already fetched aren't asked for twice. */}
      <div className="route-body" id={body} hidden={!open}>
        <div className="route-cols">
          <section>
            <h3>{t(comp.returnDate ? 'Outbound flights' : 'Leg by leg')}</h3>
            {items}
            {comp.returnDate && (
              <div className="leg-return">
                <strong>{t('Return')}: {longDate(comp.returnDate)}{s.separateTickets ? ` ${t('(dates per ticket below)')}` : ''}</strong>
                <span>{t('The price is for the round trip. “Where to book” shows the matching return flight; on Google Flights you pick it after the outbound.')}</span>
              </div>
            )}
          </section>
          <section>
            <h3>{t('Cost')}{comp.passengers > 1 ? ` · ${t('{n} travellers', { n: comp.passengers })}` : ''}</h3>
            {cashCosts.map((c) => (
              <div className="cost" key={c.kind}><span>{tx(c.label)} <span className="small">{tx(c.note)}</span></span><span>{brl(c.amount)}</span></div>
            ))}
            <div className="cost-total"><span>{t('Total')}</span><span>{brl(s.total)}</span></div>
            {risk && <div className="cost" data-cash="false"><span>{tx(risk.label)} <span className="small">{tx(risk.note)}</span></span><span>{brl(risk.amount)}</span></div>}
            <BookStart s={s} comp={comp} {...book} />
            <div className="gf-links">
              <span className="small">{t('Or search Google Flights yourself:')}</span>
              {bookingsOf(s, comp).map((b) => (
                <a key={b.ticket} href={flightsLink(b)} target="_blank" rel="noreferrer">
                  {s.separateTickets ? `${t('Ticket {n}', { n: b.ticket })}: ${b.from} → ${b.to}` : `${b.from} → ${b.to}`} · {range(b.departDate, b.returnDate)}, {t(b.returnDate ? 'round trip' : 'one way')} ↗
                </a>
              ))}
            </div>
          </section>
          <section>
            {s.separateTickets ? (
              <div className="risks" data-all={allRisks}>
                <h3 className="warn">{t('What you take on')}</h3>
                {s.risks.map((r, i) => <p key={i}><strong>{tx(r.title)}</strong> {tx(r.detail)}</p>)}
                {s.risks.length > 1 && <button className="linkbtn risks-more" aria-expanded={allRisks} onClick={() => setAllRisks(!allRisks)}>{allRisks ? t('Show fewer') : t('Show {n} more', { n: s.risks.length - 1 })}</button>}
              </div>
            ) : (
              <div>
                <h3>{t('One ticket, fully protected')}</h3>
                <p><strong>{t('Delays:')}</strong> {t('if a leg is late, the airline rebooks you at no cost.')}</p>
                <p><strong>{t('Bags:')}</strong> {t('not included. One you add is checked through to {city}.', { city: city(comp.destination.city) })}</p>
              </div>
            )}
          </section>
        </div>
        {book.state.kind === 'done' && (
          <div className="book">
            <h3>{t('Where to book')}</h3>
            {book.state.tickets.map((b, i) => <TicketOffers key={b.ticket} b={b} separate={s.separateTickets} primary={i === 0} />)}
            <span className="small">{comp.passengers > 1 ? t('Fare for {n} travellers.', { n: comp.passengers }) : t('Fare for one traveller.')} {t('Bags not included. Prices can change until you pay.')}</span>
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
        {busy ? t('Asking the airline and agencies…') : s.separateTickets ? t('Where to book these {n} tickets', { n: s.tickets }) : t('Where to book')}
      </button>
      <span className="small" role={state.kind === 'failed' ? 'alert' : undefined}>
        {state.kind === 'failed' ? tx(state.message)
          : busy ? t('This can take up to a minute.')
            : t('Live prices from the airline and agencies, each with a link to book. Uses up to {n} searches.', { n: bookingSearchCount(s, !!comp.returnDate) })}
      </span>
    </div>
  );
}

const PART = { together: null, departing: 'Outbound only', returning: 'Return only' } as const;

function TicketOffers({ b, separate, primary }: { b: TicketBooking; separate: boolean; primary: boolean }) {
  return (
    <section className="book-ticket" aria-label={t('Ticket {n}', { n: b.ticket })}>
      {separate && <h4>{t('Ticket {n}', { n: b.ticket })}: {b.from} → {b.to} · {range(b.departDate, b.returnDate)}</h4>}
      {b.returnLegs.length > 0 && (
        <div className="book-return">
          <strong>{t('Return flight')}{b.returnDate ? ` · ${longDate(b.returnDate)}` : ''}</strong>
          {b.returnLegs.map((l, i) => (
            <span key={i}>{l.from} {l.departTime} → {l.to} {l.arriveTime} · {l.flightNumber.startsWith(l.carrier) ? l.flightNumber : `${l.carrier} ${l.flightNumber}`} · {dur(l.durationMin)}</span>
          ))}
        </div>
      )}
      {b.message && <div className="notice">{tx(b.message)}</div>}
      {b.offers.length > 0 && (
        <ul className="offers">
          {b.offers.map((o, i) => (
            <li className="offer" key={i}>
              <div className="offer-who">
                <strong>{o.seller}</strong>
                <span className="small">{[t(o.airline ? 'Airline' : 'Travel agency'), PART[o.part] && t(PART[o.part]!), o.title].filter(Boolean).join(' · ')}</span>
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
  if (!o.request) return <span className="small">{t('Book on their site or by phone')}</span>;
  if (!o.request.postData) return <a className={cls} href={o.request.url} target="_blank" rel="noreferrer">{t('Book with {x}', { x: o.seller })} ↗</a>;
  return (
    <form method="post" action={o.request.url} target="_blank" rel="noreferrer">
      {[...new URLSearchParams(o.request.postData)].map(([k, v], i) => <input key={i} type="hidden" name={k} value={v} />)}
      <button className={cls} type="submit">{t('Book with {x}', { x: o.seller })} ↗</button>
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

  if (error) return <div className="section"><div className="quiet"><h2>{t("We couldn't open this deal")}</h2><p>{tx(error)}</p><a className="btn btn-secondary" href="#/">{t('Back to deals')}</a></div></div>;
  if (!data) return <Placeholder />;
  const { card, comparison: comp } = data;
  const best = comp.strategies.find((s) => s.best);

  const recheck = async () => {
    setChecking(true);
    try { const r = await api.recheck(id); setCheck(r); if (r.state !== 'unavailable') await load(); } catch (e) { setError(String((e as Error).message)); } finally { setChecking(false); }
  };

  const selfTransfer = best?.connections.filter((c) => c.selfTransfer).map((c) => `${c.airportChange ? t('Airport change {x}', { x: c.airportChange }) : t('Same airport at {at}', { at: c.at })}, ${t('{d} buffer', { d: c.overnight ? t('overnight') : dur(c.minutes) })}`).join('; ');
  return (
    <>
      <div className="trip-head">
        <div className="trip-title">
          <a href="#/" className="back">← {t('Deals')}</a>
          <h1>{city(card.city)}</h1>
          <p className="trip-place">{country(card.country)} · {card.code}</p>
          {best && (
            <>
              <p className="standfirst">{tx(comp.recommendation ?? '')}</p>
              <p className="meta">{t('Our pick: option {x}.', { x: best.letter })} {best.separateTickets ? `${selfTransfer}. ${t('Read the self-transfer risks before booking.')}` : t('One ticket. Delays and missed connections are the airline’s problem, not yours.')}</p>
            </>
          )}
        </div>
        <div className="trip-facts">
          <dl>
            <div><dt>{t('Outbound')}</dt><dd>{longDate(comp.departDate)}</dd></div>
            {comp.returnDate && <div><dt>{t('Return')}</dt><dd>{longDate(comp.returnDate)}</dd></div>}
            <div><dt>{t('Travellers')}</dt><dd>{count(comp.passengers, '{n} adult', '{n} adults')}</dd></div>
            <div><dt>{t('Bags')}</dt><dd>{t('Not included')}</dd></div>
            <div><dt>{t('Prices checked')}</dt><dd>{ago(comp.checkedAt)}</dd></div>
          </dl>
          <div className="row">
            <button className="btn btn-secondary" onClick={recheck} disabled={checking} aria-busy={checking}>{t(checking ? 'Checking prices…' : 'Check current price')}</button>
            <button className="linkbtn" aria-pressed={saved} onClick={() => setSaved(toggleSaved(id))}>{t(saved ? 'Saved ✓' : 'Save deal')}</button>
          </div>
        </div>
      </div>

      {check && <RecheckResult r={check} />}
      {data.status === 'expired' && !check && <div className="section"><div className="notice">{t('This deal has expired. Prices below are from the last check.')}</div></div>}

      <div className="section">
        <div className="routes">
          <div className="route-head" aria-hidden>
            <span>{t('Route')}</span><span>{t('Tickets')}</span><span>{t('Door to door')}</span><span className="route-total">{t('Total')}</span><span className="route-vs">{comp.strategies.some((s) => s.kind === 'conventional') ? t('Against {x}', { x: comp.strategies.find((s) => s.kind === 'conventional')!.letter }) : ''}</span><span />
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
      <span className="sr-only">{t('Loading…')}</span>
      <div aria-hidden>{bar('260px', 56)}</div>
      <div aria-hidden>{[1, 2, 3].map((k) => <div className="sk-row" key={k}>{bar('60%', 20)}{bar('70%')}{bar('40%')}{bar('65%', 22)}{bar('70%', 16)}</div>)}</div>
    </div>
  );
}

function RecheckResult({ r }: { r: Recheck }) {
  return (
    <div className="section" role="status">
      {r.state === 'unchanged' && <div className="notice">{t('Price confirmed just now: {x}.', { x: brl(r.price) })}</div>}
      {r.state === 'unavailable' && <div className="notice">{tx(r.message)}</div>}
      {r.state === 'price_changed' && (
        <div className="quiet">
          <h2>{t('{route} is now {price}', { route: r.route, price: brl(r.after) })}</h2>
          <div className="changed">
            <s className="was"><span className="sr-only">{t('before')} </span>{brl(r.before)}</s>
            <span className="price">{brl(r.after)}</span>
            <span>{t(r.after > r.before ? '{x} more' : '{x} less', { x: brl(Math.abs(r.after - r.before)) })}</span>
          </div>
          <p>{r.after < r.typical ? t('Still {x} below the typical {y} for this route.', { x: brl(r.typical - r.after), y: brl(r.typical) }) : t('Now at or above the typical {y} for this route.', { y: brl(r.typical) })}</p>
          <a className="btn btn-secondary" href="#/">{t('See similar deals')}</a>
        </div>
      )}
      {r.state === 'expired' && (
        <div className="expired">
          <h2>{t('This deal has expired')}</h2>
          <p>{t('The {x} fare is no longer offered. Here are the closest alternatives we have right now.', { x: brl(r.before) })}</p>
          {r.alternatives.map((a) => (
            <a className="alt" key={a.id} href={`#/deal/${a.id}`}><span><strong>{city(a.name)}</strong><span className="meta">{a.route}</span></span><span className={a.tag === 'Self-transfer' ? 'warn' : 'meta'}>{tx(a.tag)}</span><span className="price">{brl(a.price)}</span></a>
          ))}
          {!r.alternatives.length && <p>{t('No close alternatives right now.')}</p>}
        </div>
      )}
    </div>
  );
}
