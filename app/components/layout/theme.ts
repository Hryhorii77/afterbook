'use client';

import { useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';
export const THEME_KEY = 'afterbook-theme';

/** The page's background, `--bg` in tokens.css (a test compares them): needed before any stylesheet is read. */
export const PAGE_BG: Record<Theme, string> = { dark: '#121214', light: '#fafaf9' };

/** `share` of the way from one #rrggbb colour to another, 0 to 1. */
export function mixHex(from: string, to: string, share: number) {
  const part = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  const s = Math.min(1, Math.max(0, share));
  return `#${[1, 3, 5].map((i) => Math.round(part(from, i) + (part(to, i) - part(from, i)) * s).toString(16).padStart(2, '0')).join('')}`;
}

/** The strip behind the clock on Android and on iPhones before iOS 26 (newer ones: `.simple-glow i`). One tag, made here and not by
 *  Next's `viewport`: that can only follow the phone's own light or dark setting, so a light phone put a white strip over the
 *  dark site (a tester's Android, 2026-12-30). */
export function setTopColor(color: string) {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);
  }
  if (meta.content !== color) meta.content = color;
}

// Runs in <head> before first paint (see layout.tsx) so the page never flashes
// the wrong theme: saved choice first, else the OS setting, else dark.
export const THEME_INIT_SCRIPT = `try{var t=localStorage.getItem('${THEME_KEY}');if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='dark'}try{var m=document.createElement('meta');m.name='theme-color';m.content=document.documentElement.dataset.theme==='light'?'${PAGE_BG.light}':'${PAGE_BG.dark}';document.head.append(m)}catch(e){}`;

/** Applies the init script's choice if it never ran: Next 16 serves a 404 (and an error page) as a
 *  bare shell without our <head>, so the inline script is missing there and the page stayed dark. */
function ensureTheme() {
  if (document.documentElement.dataset.theme) return;
  let t: string | null = null;
  try {
    t = localStorage.getItem(THEME_KEY);
  } catch {
    // blocked storage: fall through to the OS setting
  }
  document.documentElement.dataset.theme = t === 'light' || t === 'dark' ? t : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  setTopColor(PAGE_BG[readTheme()]);
}

function readTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/** Current theme, kept in sync with the data-theme attribute on <html>. */
export function useTheme(): Theme {
  // 'dark' on the server and first client render, matching the CSS default;
  // the effect then reads what the init script actually set.
  const [theme, setTheme] = useState<Theme>('dark');
  useEffect(() => {
    ensureTheme();
    setTheme(readTheme());
    const observer = new MutationObserver(() => setTheme(readTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

export function setStoredTheme(next: Theme) {
  document.documentElement.dataset.theme = next;
  setTopColor(PAGE_BG[next]);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // Private mode / blocked storage: the switch still works for this page view.
  }
}
