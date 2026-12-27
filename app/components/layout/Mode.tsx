'use client';

import { createContext, useContext, useEffect, useState, useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { modeCookie, shownMode, switchTarget, type Mode } from '@/lib/mode';
import { useLang } from './Lang';

// Simple or Pro (lib/mode.ts). The root layout reads the cookie; the home page reads the same cookie on the server and
// sends one version or the other. `mode` is the choice (null: not in the preview), `shown` what this page is.
const ModeContext = createContext<{ mode: Mode | null; setMode: (m: Mode) => void; sync: (m: Mode | null) => void }>({ mode: null, setMode: () => {}, sync: () => {} });

export function ModeProvider({ initial, children }: { initial: Mode | null; children: React.ReactNode }) {
  const [mode, set] = useState(initial);
  const setMode = (m: Mode) => {
    document.cookie = modeCookie(m, window.location.protocol === 'https:');
    set(m);
  };
  return <ModeContext.Provider value={{ mode, setMode, sync: set }}>{children}</ModeContext.Provider>;
}

export function useMode() {
  const ctx = useContext(ModeContext);
  return { ...ctx, shown: shownMode(ctx.mode, usePathname() ?? '/') };
}

/** Rendered by a page that has both versions, with the choice the server read for it: the header follows the page. They
 *  could differ when another tab had switched since this one loaded, or when Back shows a page kept from before. */
export function ModeSync({ mode }: { mode: Mode | null }) {
  const { sync } = useContext(ModeContext);
  useEffect(() => sync(mode), [mode, sync]);
  return null;
}

/** Simple | Pro, under the header, only in the preview. Switching leaves the page like any link does: an open swap form
 *  closes, and a run in progress asks the wallet for nothing more (`mustBeOnScreen`, useSwapWallet.ts). */
export function ModeSwitch() {
  const { mode, shown, setMode } = useMode();
  const { lang, t } = useLang();
  const router = useRouter();
  const path = usePathname() ?? '/';
  const [pending, start] = useTransition();
  if (!mode) return null;
  const pick = (m: Mode) => {
    if (m === shown) return;
    // One transition, so the header and the page change together. The refresh also drops pages the router kept from the
    // other version (Back would show one).
    start(() => {
      setMode(m);
      const to = switchTarget(path);
      if (path !== to) router.push(to);
      router.refresh();
    });
  };
  return (
    <div className="mode-bar" lang={lang} aria-busy={pending}>
      <div className="carry-direction-toggle swap-side-toggle" role="group" aria-label={t.mode.label}>
        {(['simple', 'pro'] as const).map((m) => (
          <button key={m} type="button" aria-pressed={shown === m} className={shown === m ? 'carry-direction-tab carry-direction-tab-active' : 'carry-direction-tab'} onClick={() => pick(m)}>
            {t.mode[m]}
          </button>
        ))}
      </div>
    </div>
  );
}
