import { useEffect, useState } from 'react';
import { api } from '../client';
import { ago, clock, longDate } from '../format';

type Alert = Awaited<ReturnType<typeof api.notifications>>[number];

/** The day an alert came in, in the visitor's own time zone. */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA');

export function Alerts() {
  const [items, setItems] = useState<Alert[] | null>(null);
  useEffect(() => { api.notifications().then(setItems).catch(() => setItems([])); }, []);
  const days = [...new Set(items?.map((n) => dayOf(n.at)))];
  return (
    <>
      <header className="masthead masthead-page"><div><h1>Alerts</h1><p>Exceptional deals, as discovery finds them.</p></div></header>
      <section className="section">
        {!items ? <p role="status">Loading…</p> : !items.length ? <div className="quiet"><p>No alerts yet. You'll get one when a fare is far below typical.</p><a className="btn btn-secondary" href="#/">Browse deals</a></div> : days.map((day) => (
          <div className="day" key={day}>
            <h2>{longDate(day)}</h2>
            <ul>
              {items.filter((n) => dayOf(n.at) === day).map((n) => (
                <li key={n.id}>
                  <a href={`#/deal/${n.dealId}`}>{n.title}</a>
                  <span className="meta">{n.body}</span>
                  <span className="meta" title={ago(n.at)}>{clock(n.at)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </>
  );
}
