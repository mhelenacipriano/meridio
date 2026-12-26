import { useEffect, useId, useRef, useState } from 'react';
import type { Meta } from './client';
import { Chevron } from './ui';
import { t } from './i18n';

/** Lower case without accents, so "sao" finds São Paulo and "florianopolis" finds Florianópolis. */
export const plain = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export function matchAirports(airports: Meta['airports'], query: string) {
  const q = plain(query.trim());
  if (!q) return airports;
  // A code or a name that starts with what was typed comes before one that only contains it.
  const rank = (a: Meta['airports'][number]) => (plain(a.code).startsWith(q) || plain(a.city).startsWith(q) ? 0 : 1);
  return airports.filter((a) => plain(a.code).startsWith(q) || plain(a.city).includes(q)).sort((x, y) => rank(x) - rank(y));
}

interface Props {
  airports: Meta['airports'];
  selected: string[];
  any: boolean;
  labelledBy: string;
  onMine: () => void;
  onAny: () => void;
  onToggle: (code: string) => void;
}

/**
 * "My airports" or any: "My airports" opens a searchable list, and the chosen
 * airports show as tags underneath. Each pick applies at once.
 */
export function AirportPicker({ airports, selected, any, labelledBy, onMine, onAny, onToggle }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const found = matchAirports(airports, query);
  const current = found[Math.min(active, found.length - 1)];

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => {
    if (open && current) document.getElementById(`${id}-${current.code}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, current, id]);

  const show = () => { setQuery(''); setActive(0); setOpen(true); };
  const close = () => { setOpen(false); button.current?.focus(); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (found.length) setActive((Math.min(active, found.length - 1) + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (current) onToggle(current.code);
    }
  };

  const cityOf = (code: string) => airports.find((a) => a.code === code)?.city ?? '';
  const mine = () => {
    if (any) { onMine(); show(); } else if (open) setOpen(false); else show();
  };

  return (
    <>
      <div className="picker" ref={root} onKeyDown={(e) => { if (open && e.key === 'Escape') { e.preventDefault(); close(); } }}>
        <div className="seg" role="group" aria-labelledby={labelledBy}>
          <button ref={button} type="button" className="seg-opt" aria-pressed={!any} aria-haspopup="listbox" aria-expanded={open} onClick={mine}>
            {t('My airports')} <Chevron up={open} />
          </button>
          <button type="button" className="seg-opt" aria-pressed={any} onClick={() => { setOpen(false); onAny(); }}>{t('Any Brazilian airport')}</button>
        </div>
        {open && (
          <div className="picker-panel">
            <input className="picker-input" autoFocus role="combobox" aria-expanded="true" aria-controls={`${id}-list`}
              aria-activedescendant={current ? `${id}-${current.code}` : undefined} aria-label={t('Search airports')} placeholder={t('Search city or code')}
              value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKey} />
            <ul className="picker-list" role="listbox" aria-multiselectable="true" aria-label={t('Airports')} id={`${id}-list`}>
              {found.map((a, i) => (
                <li key={a.code} id={`${id}-${a.code}`} role="option" aria-selected={selected.includes(a.code)} data-active={a === current}
                  className="picker-option" onPointerMove={() => setActive(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => onToggle(a.code)}>
                  <span className="picker-check" aria-hidden>{selected.includes(a.code) ? '✓' : ''}</span>
                  <strong>{a.code}</strong> <span>{a.city}</span>
                </li>
              ))}
            </ul>
            {!found.length && <div className="picker-none">{t('No airport matches “{x}”.', { x: query })}</div>}
            <div className="picker-foot">
              <span>{selected.length === 1 ? t('Keep at least one airport.') : t('{n} selected', { n: selected.length })}</span>
              <button className="linkbtn" onClick={close}>{t('Done')}</button>
            </div>
          </div>
        )}
      </div>
      {!any && (
        <ul className="tags" aria-label={t('Selected airports')}>
          {selected.map((code) => (
            <li key={code}>
              {selected.length === 1 ? <span className="tag"><strong>{code}</strong> {cityOf(code)}</span> : (
                <button type="button" className="tag" aria-label={t('Remove {x}', { x: `${cityOf(code)} (${code})` })}
                  onClick={() => { onToggle(code); button.current?.focus(); }}>
                  <strong>{code}</strong> {cityOf(code)} <span className="tag-x" aria-hidden>×</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
