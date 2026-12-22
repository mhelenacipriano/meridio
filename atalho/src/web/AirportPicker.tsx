import { useEffect, useId, useRef, useState } from 'react';
import type { Meta } from './client';

/** Lower case without accents, so "sao" finds São Paulo and "florianopolis" finds Florianópolis. */
export const plain = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export function matchAirports(airports: Meta['airports'], query: string) {
  const q = plain(query.trim());
  return airports.filter((a) => !q || plain(a.code).startsWith(q) || plain(a.city).includes(q));
}

/** Dropdown with a search box for choosing departure airports. Each pick applies at once. */
export function AirportPicker({ airports, selected, onToggle }: { airports: Meta['airports']; selected: string[]; onToggle: (code: string) => void }) {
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
    } else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };

  return (
    <div className="picker" ref={root}>
      <button ref={button} className="picker-button" aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? setOpen(false) : show())}>
        <span>{selected.join(', ')}</span><span aria-hidden>▾</span>
      </button>
      {open && (
        <div className="picker-panel">
          <input className="picker-input" autoFocus role="combobox" aria-expanded="true" aria-controls={`${id}-list`}
            aria-activedescendant={current ? `${id}-${current.code}` : undefined} aria-label="Search airports" placeholder="Search city or code"
            value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKey} />
          <ul className="picker-list" role="listbox" aria-multiselectable="true" aria-label="Airports" id={`${id}-list`}>
            {found.map((a, i) => (
              <li key={a.code} id={`${id}-${a.code}`} role="option" aria-selected={selected.includes(a.code)} data-active={a === current}
                className="picker-option" onPointerMove={() => setActive(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => onToggle(a.code)}>
                <span className="picker-check" aria-hidden>{selected.includes(a.code) ? '✓' : ''}</span>
                <strong>{a.code}</strong> <span>{a.city}</span>
              </li>
            ))}
          </ul>
          {!found.length && <div className="picker-none">No airport matches “{query}”.</div>}
          <div className="picker-foot">
            <span>{selected.length === 1 ? 'Keep at least one airport.' : `${selected.length} selected`}</span>
            <button className="linkbtn" onClick={close}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}
