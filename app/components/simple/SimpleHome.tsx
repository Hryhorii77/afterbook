'use client';

import { useLang } from '../layout/Lang';

// The Simple home page. For now only a note for people in the preview (lib/mode.ts); the total, "My stocks" and Buy come
// with plan tasks 8 and 9.
export function SimpleHome() {
  const { lang, t } = useLang();
  return (
    <main className="simple-home" lang={lang}>
      <h1>{t.simple.title}</h1>
      <p>{t.simple.body}</p>
      <p className="geo-note">{t.home.legal} <a className="emph-link" href="/terms">{t.home.terms}</a></p>
    </main>
  );
}
