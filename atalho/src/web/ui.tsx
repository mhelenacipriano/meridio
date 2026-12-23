import { versusUsual, type Usual } from './fares';
import { brl } from './format';
import { t } from './i18n';

interface Against { price: number; baseline: number; usual: Usual }

/** The usual price beside a fare, crossed out when the fare beats this route's own. */
export function Was({ price, baseline, usual }: Against) {
  const v = versusUsual(price, baseline, usual);
  if (v.crossOut) return <s className="was"><span className="sr-only">{t('usually')} </span>{brl(baseline)}</s>;
  if (v.direction === 'same') return null;
  return <span className="was">{t(usual === 'own' ? 'usually' : 'average')} {brl(baseline)}</span>;
}

/** The difference in reais. `red` marks a fare far enough below usual to be a deal, confirmed or not. */
export function Saving({ price, baseline, usual, red }: Against & { red: boolean }) {
  const v = versusUsual(price, baseline, usual);
  const x = brl(v.amount);
  const text = v.direction === 'same' ? t(usual === 'own' ? 'about usual' : 'about average')
    : usual === 'average' ? t(v.direction === 'under' ? '{x} under average' : '{x} over average', { x })
      : t(v.direction === 'under' ? 'Save {x}' : '{x} more', { x });
  return <span className={`saving saving-${v.direction}`} data-red={red}>{text}</span>;
}

export const Arrow = () => (
  <svg className="chev" width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M2 7h10M8 3l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
);

export const Chevron = ({ up = false }: { up?: boolean }) => (
  <svg className="chev" width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d={up ? 'M3 9l4-4 4 4' : 'M3 5l4 4 4-4'} fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
);

/** A fare against a line: the usual price. */
export const Mark = () => (
  <svg width="19" height="22" viewBox="0 0 19 22" aria-hidden><rect y="7" width="10" height="8" fill="#c5280e" /><rect x="10" width="2.4" height="22" fill="currentColor" /></svg>
);
