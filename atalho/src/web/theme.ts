// Light or dark. index.html sets it on <html> before the first paint; this keeps it up to date.

import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';
const KEY = 'meridio.theme';
const listeners = new Set<() => void>();
const current = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

function show(next: Theme) {
  document.documentElement.dataset.theme = next;
  listeners.forEach((f) => f());
}

export function setTheme(next: Theme) {
  try { localStorage.setItem(KEY, next); } catch { /* kept for this visit only */ }
  show(next);
}

// Until the visitor chooses, follow the device.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  let chosen: string | null = null;
  try { chosen = localStorage.getItem(KEY); } catch { /* no storage */ }
  if (!chosen) show(e.matches ? 'dark' : 'light');
});

export const useTheme = () => useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, current);
