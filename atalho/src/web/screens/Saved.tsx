import { useEffect, useState } from 'react';
import { nightsBetween } from '../../shared/dates';
import type { DealCard } from '../../shared/types';
import { api } from '../client';
import { usualOf } from '../fares';
import { brl, dur } from '../format';
import { city, count, country, range, t, tx } from '../i18n';
import { Arrow, Saving, Was } from '../ui';

const KEY = 'atalho.saved.v1';
const read = (): string[] => JSON.parse(localStorage.getItem(KEY) ?? '[]');
export const isSaved = (id: string) => read().includes(id);
export function toggleSaved(id: string): boolean {
  const s = read();
  const on = !s.includes(id);
  localStorage.setItem(KEY, JSON.stringify(on ? [id, ...s] : s.filter((x) => x !== id)));
  return on;
}

function Row({ d, minPctBelow }: { d: DealCard; minPctBelow: number }) {
  const usual = usualOf(d.baselineSource);
  const notes = d.tags.filter((x) => x !== 'Direct' && x !== 'Self-transfer').map(tx);
  return (
    <li>
      <a className="fare" href={`#/deal/${d.id}`}>
        <span className="fare-dest"><strong>{city(d.city)}</strong><span>{[country(d.country), d.code, ...notes].join(' · ')}</span></span>
        <span className="fare-dates">{range(d.departDate, d.returnDate)}{d.returnDate && <small>{count(nightsBetween(d.departDate, d.returnDate), '{n} night', '{n} nights')}</small>}{!d.returnDate && <small>{t('One way')}</small>}</span>
        <span className="fare-from">{d.from}</span>
        <span className="fare-flight">{[d.selfTransfer ? t('Separate tickets') : tx(d.stops), d.durationMin ? dur(d.durationMin) : null].filter(Boolean).join(' · ')}<small>{d.route}</small></span>
        <span className="fare-vs"><Saving price={d.price} baseline={d.typical} usual={usual} red={1 - d.price / d.typical >= minPctBelow} /></span>
        <span className="fare-price"><Was price={d.price} baseline={d.typical} usual={usual} /><span className="price">{brl(d.price)}</span></span>
        <span className="fare-go" aria-hidden><Arrow /></span>
      </a>
    </li>
  );
}

export function Saved() {
  const [cards, setCards] = useState<DealCard[] | null>(null);
  const [minPctBelow, setMin] = useState(Infinity);
  useEffect(() => {
    api.meta().then((m) => setMin(m.minPctBelow)).catch(() => {});
    Promise.all(read().map((id) => api.deal(id).then((d) => d.card).catch(() => null))).then((x) => setCards(x.filter((c): c is DealCard => !!c)));
  }, []);
  return (
    <>
      <header className="masthead masthead-page"><div><h1>{t('Saved')}</h1><p>{t('Deals you saved on this device.')}</p></div></header>
      <section className="section">
        {!cards ? <p role="status">{t('Loading…')}</p> : cards.length ? (
          <div className="fares">
            <div className="fare fare-head" aria-hidden><span>{t('Destination')}</span><span>{t('Dates')}</span><span>{t('From')}</span><span>{t('Flight')}</span><span>{t('You save')}</span><span className="fare-price">{t('Total')}</span><span /></div>
            <ul>{cards.map((c) => <Row key={c.id} d={c} minPctBelow={minPctBelow} />)}</ul>
          </div>
        ) : <div className="quiet"><p>{t('No saved deals yet. Open a deal and choose “Save deal”.')}</p><a className="btn btn-secondary" href="#/">{t('Browse deals')}</a></div>}
      </section>
    </>
  );
}
