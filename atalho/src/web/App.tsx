import { useEffect, useState } from 'react';
import { Alerts } from './screens/Alerts';
import { DealScreen } from './screens/Deal';
import { FeedScreen } from './screens/Feed';
import { Health } from './screens/Health';
import { Saved } from './screens/Saved';
import { setLang, t, useLang } from './i18n';
import { setTheme, useTheme } from './theme';
import { Mark } from './ui';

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

/** Language and light or dark, at the end of the top bar. */
function Prefs() {
  const lang = useLang();
  const dark = useTheme() === 'dark';
  return (
    <div className="prefs">
      <div className="langs" role="group" aria-label={t('Language')}>
        <button lang="en" aria-label="English" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>EN</button>
        <button lang="pt-BR" aria-label="Português" aria-pressed={lang === 'pt'} onClick={() => setLang('pt')}>PT</button>
      </div>
      <button className="theme" aria-label={t('Dark mode')} title={t('Dark mode')} aria-pressed={dark} onClick={() => setTheme(dark ? 'light' : 'dark')}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden><circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M9 2a7 7 0 0 1 0 14z" fill="currentColor" /></svg>
      </button>
    </div>
  );
}

export function App() {
  useLang(); // the whole page is redrawn in the new language
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const on = () => { setRoute(parse(location.hash)); window.scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  const cur = (n: Route['name']) => (route.name === n || (n === 'feed' && route.name === 'deal') ? 'page' : undefined);
  return (
    <div className="page">
      <nav className="topnav" aria-label={t('Main')}>
        <a className="brand" href="#/"><Mark />Meridio</a>
        <div className="topnav-links">
          <a href="#/" aria-current={cur('feed')}>{t('Deals')}</a>
          <a href="#/saved" aria-current={cur('saved')}>{t('Saved')}</a>
          <a href="#/alerts" aria-current={cur('alerts')}>{t('Alerts')}</a>
        </div>
        <Prefs />
      </nav>
      <main>
        {route.name === 'feed' && <FeedScreen />}
        {route.name === 'deal' && <DealScreen key={route.id} id={route.id} />}
        {route.name === 'health' && <Health />}
        {route.name === 'alerts' && <Alerts />}
        {route.name === 'saved' && <Saved />}
      </main>
      <footer className="foot">
        <span>{t('Meridio finds fares well below their usual price. Prices can change until you book.')}</span>
        <a href="#/health" aria-current={cur('health')}>{t('Discovery status')}</a>
      </footer>
    </div>
  );
}
