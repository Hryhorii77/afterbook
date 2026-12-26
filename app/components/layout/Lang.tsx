'use client';

import { createContext, useContext, useState } from 'react';
import { usePathname } from 'next/navigation';
import { en } from '@/lib/i18n/en';
import { uk } from '@/lib/i18n/uk';
import { isTranslated, langCookie, type Lang } from '@/lib/i18n/lang';

// The chosen language for every component: `const { lang, t } = useLang()`, then `t.home.title`. The root layout reads the
// cookie, so the server's HTML is already in it. Switching changes the texts in place, with no reload, so it never closes a
// panel or a trade that is open.
const STRINGS = { en, uk };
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

export function LangToggle() {
  const { lang, setLang, t } = useLang();
  const next = lang === 'en' ? 'uk' : 'en';
  return (
    <button type="button" className="theme-toggle lang-toggle" lang={next} onClick={() => setLang(next)} aria-label={t.lang.switchLabel} title={t.lang.switchLabel}>
      {t.lang.switchTo}
    </button>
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
