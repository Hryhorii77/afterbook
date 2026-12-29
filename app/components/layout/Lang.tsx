'use client';

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { en, type Strings } from '@/lib/i18n/en';
import { uk } from '@/lib/i18n/uk';
import { isTranslated, langCookie, LANG_INFO, LANGS, type Lang } from '@/lib/i18n/lang';

// The chosen language for every component: `const { lang, t } = useLang()`, then `t.home.title`. The root layout reads the
// cookie, so the server's HTML is already in it. Switching changes the texts in place, with no reload, so it never closes a
// panel or a trade that is open.
const STRINGS: Record<Lang, Strings> = { en, uk };
const LangContext = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: 'en', setLang: () => {} });

export function LangProvider({ initial, children }: { initial: Lang; children: React.ReactNode }) {
  const [lang, set] = useState(initial);
  const setLang = (l: Lang) => {
    set(l);
    document.cookie = langCookie(l, window.location.protocol === 'https:');
  };
  return <LangContext.Provider value={{ lang, setLang }}>{children}</LangContext.Provider>;
}

export function useLang() {
  const ctx = useContext(LangContext);
  return { ...ctx, t: STRINGS[ctx.lang] };
}

/** The header's globe: a list of the languages, each in its own name (a flag is a country, not a language). Arrow keys,
 *  Home and End move in the list; Escape closes it and goes back to the button. */
export function LangMenu() {
  const { lang, setLang, t } = useLang();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = () => [...(wrap.current?.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]') ?? [])];

  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') return close();
    if (e.key === 'Tab') return setOpen(false);
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? (at + 1) % list.length : e.key === 'ArrowUp' ? (at <= 0 ? list.length : at) - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    list[to].focus();
  };

  return (
    <div className="lang-wrap" ref={wrap} onKeyDown={onKeyDown}>
      <button ref={button} type="button" className="theme-toggle" aria-label={`${t.lang.choose}: ${LANG_INFO[lang].name}`} title={t.lang.choose} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z" />
        </svg>
      </button>
      {open && (
        <div className="lang-menu" role="menu" aria-label={t.lang.choose}>
          {LANGS.map((l) => (
            <button
              key={l}
              type="button"
              role="menuitemradio"
              aria-checked={l === lang}
              tabIndex={-1}
              lang={l}
              onClick={() => {
                setLang(l);
                close();
              }}
            >
              {LANG_INFO[l].name}
              {l === lang && (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Under the header, for someone reading in Ukrainian on a page that isn't translated yet. */
export function PageLangNote() {
  const { lang, t } = useLang();
  const path = usePathname() ?? '/';
  if (!t.lang.pageInEnglish || isTranslated(path)) return null;
  return (
    <p className="lang-note" lang={lang}>
      {t.lang.pageInEnglish}
    </p>
  );
}
