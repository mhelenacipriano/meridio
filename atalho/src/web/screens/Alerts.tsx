import { useEffect, useState } from 'react';
import { api } from '../client';
import { ago } from '../format';

export function Alerts() {
  const [items, setItems] = useState<Awaited<ReturnType<typeof api.notifications>> | null>(null);
  useEffect(() => { api.notifications().then(setItems).catch(() => setItems([])); }, []);
  return (
    <>
      <header className="feed-head"><h1>Alerts</h1><p>Exceptional deals, as discovery finds them.</p></header>
      <section className="deals">
        {!items ? <h3>Loading…</h3> : !items.length ? <div className="empty"><h3>No alerts yet</h3><p>You'll get one when a fare is far below typical.</p></div> : (
          <div className="log" style={{ maxWidth: 720, fontSize: 15 }}>
            {items.map((n) => (
              <div key={n.id}><a href={`#/deal/${n.dealId}`} style={{ fontWeight: 800 }}>{n.title}</a><div className="small">{n.body} · {ago(n.at)}</div></div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
