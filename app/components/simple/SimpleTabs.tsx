'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SIMPLE_TABS, simpleTabOf, type SimpleTab } from '@/lib/mode';
import { useLang } from '../layout/Lang';
import { useMode } from '../layout/Mode';
import { PAGE_BG, mixHex, setTopColor, useTheme, type Theme } from '../layout/theme';

const ICONS: Record<SimpleTab, string> = { home: 'M4 11l8-7 8 7v9H4z', stocks: 'M4 17l5-6 4 3 7-8', history: 'M5 6h14M5 12h14M5 18h9' };

/** The same colour for the strip behind the clock where a phone takes it from theme-color (Android, iPhones before iOS 26):
 *  the gradient's own at this scroll. Returns the lit screen's colour. simple.css decides which screens are lit, so the page is read again when it changes. */
function useTopColor(glow: React.RefObject<HTMLDivElement | null>, on: boolean, tab: SimpleTab, theme: Theme): string {
  const [lit, setLit] = useState('');
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const now = glow.current?.querySelector('[data-on="true"]');
      const css = now && getComputedStyle(now);
      const top = css?.getPropertyValue('--lit').trim() ? css.getPropertyValue('--top').trim() : '';
      setLit(top);
      setTopColor(top ? mixHex(top, PAGE_BG[theme], window.scrollY / parseFloat(css!.getPropertyValue('--tall'))) : PAGE_BG[theme]);
    };
    const later = () => {
      frame ||= requestAnimationFrame(paint);
    };
    paint();
    const page = new MutationObserver(later);
    page.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-screen'] });
    window.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
    return () => {
      cancelAnimationFrame(frame);
      page.disconnect();
      window.removeEventListener('scroll', later);
      window.removeEventListener('resize', later);
      setTopColor(PAGE_BG[theme]);
    };
  }, [glow, on, tab, theme]);
  return lit;
}

/** Simple on a phone: the floating bar at the bottom, and the current tab's colour at the top of the page (owner, 2026-12-30). In the
 *  layout, not in each page, so both stay put between pages and the colours can fade. Which screens show them is decided in
 *  simple.css, by the page that is up. Wider screens have the same links in the header (SiteHeader.tsx). */
export function SimpleTabs() {
  const { lang, t } = useLang();
  const { shown } = useMode();
  const theme = useTheme();
  const current = simpleTabOf(usePathname() ?? '/');
  const glow = useRef<HTMLDivElement>(null);
  const lit = useTopColor(glow, shown === 'simple', current, theme);
  if (shown !== 'simple') return null;
  return (
    <>
      <div ref={glow} className="simple-glow" aria-hidden="true">
        {SIMPLE_TABS.map(({ key }) => (
          <span key={key} data-tab={key} data-on={key === current} />
        ))}
        {/* What iPhone Safari takes the colour behind the clock from. A new one for each tab, theme and colour
            (the sign-up screen has Home's on every tab): it can miss a change of colour. */}
        <i key={`${current}-${theme}-${lit}`} data-tab={current} />
      </div>
      <nav className="tab-bar simple-tabs" aria-label={t.header.main} lang={lang}>
        {SIMPLE_TABS.map(({ href, key }) => (
          <Link key={key} href={href} data-tab={key} aria-current={key === current ? 'page' : undefined}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={ICONS[key]} />
            </svg>
            <span>{t.simple[key]}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}
