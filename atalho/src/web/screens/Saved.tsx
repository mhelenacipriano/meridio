import { useEffect, useState } from 'react';
import type { DealCard } from '../../shared/types';
import { api } from '../client';
import { DealCardView } from './Feed';

const KEY = 'atalho.saved.v1';
const read = (): string[] => JSON.parse(localStorage.getItem(KEY) ?? '[]');
export const isSaved = (id: string) => read().includes(id);
export function toggleSaved(id: string): boolean {
  const s = read();
  const on = !s.includes(id);
  localStorage.setItem(KEY, JSON.stringify(on ? [id, ...s] : s.filter((x) => x !== id)));
  return on;
}

export function Saved() {
  const [cards, setCards] = useState<DealCard[] | null>(null);
  useEffect(() => {
    Promise.all(read().map((id) => api.deal(id).then((d) => d.card).catch(() => null))).then((x) => setCards(x.filter((c): c is DealCard => !!c)));
  }, []);
  return (
    <>
      <header className="feed-head"><h1>Saved</h1><p>Deals you saved on this device.</p></header>
      <section className="deals">
        {!cards ? <h3>Loading…</h3> : cards.length ? <div className="grid">{cards.map((c) => <DealCardView key={c.id} d={c} pct />)}</div>
          : <div className="empty"><h3>No saved deals yet</h3><p>Open a deal and choose “Save deal”.</p><a href="#/">Browse deals</a></div>}
      </section>
    </>
  );
}
