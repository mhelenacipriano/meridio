import { useEffect, useState } from 'react';
import { Alerts } from './screens/Alerts';
import { DealScreen } from './screens/Deal';
import { FeedScreen } from './screens/Feed';
import { Health } from './screens/Health';
import { Saved } from './screens/Saved';

type Route = { name: 'feed' } | { name: 'deal'; id: string } | { name: 'health' } | { name: 'alerts' } | { name: 'saved' };

function parse(hash: string): Route {
  const h = hash.replace(/^#\/?/, '');
  const m = h.match(/^deal\/([a-f0-9]+)/);
  if (m) return { name: 'deal', id: m[1] };
  if (h.startsWith('health')) return { name: 'health' };
  if (h.startsWith('alerts')) return { name: 'alerts' };
  if (h.startsWith('saved')) return { name: 'saved' };
  return { name: 'feed' };
}

export function App() {
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const on = () => { setRoute(parse(location.hash)); window.scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  const internal = route.name === 'health';
  const cur = (n: Route['name']) => (route.name === n || (n === 'feed' && route.name === 'deal') ? 'page' : undefined);
  return (
    <div className="page">
      <nav className="nav topnav" aria-label="Main">
        <div className="nav-brand brand"><span className="brand-mark" aria-hidden />Atalho{internal && <span className="tag tag-neutral">Internal</span>}</div>
        <a href="#/" aria-current={cur('feed')}>Deals</a>
        <a href="#/alerts" aria-current={cur('alerts')}>Alerts</a>
        <a href="#/saved" aria-current={cur('saved')}>Saved</a>
        <a href="#/health" aria-current={cur('health')}>Health</a>
      </nav>
      <nav className="mnav" aria-label="Main">
        <span className="brand-mark" aria-hidden />Atalho
        <a href="#/saved">Saved</a>
        <a href="#/alerts">Alerts</a>
      </nav>
      <main>
        {route.name === 'feed' && <FeedScreen />}
        {route.name === 'deal' && <DealScreen id={route.id} />}
        {route.name === 'health' && <Health />}
        {route.name === 'alerts' && <Alerts />}
        {route.name === 'saved' && <Saved />}
      </main>
    </div>
  );
}
