'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SIMPLE_TABS, simpleTabOf, type SimpleTab } from '@/lib/mode';
import { useLang } from '../layout/Lang';
import { useMode } from '../layout/Mode';
import { useTheme } from '../layout/theme';

const ICONS: Record<SimpleTab, string> = { home: 'M4 11l8-7 8 7v9H4z', stocks: 'M4 17l5-6 4 3 7-8', history: 'M5 6h14M5 12h14M5 18h9' };

/** Simple on a phone: the floating bar at the bottom, and the current tab's colour at the top of the page (owner, 2026-12-30). In the
 *  layout, not in each page, so both stay put between pages and the colours can fade. Which screens show them is decided in
 *  simple.css, by the page that is up. Wider screens have the same links in the header (SiteHeader.tsx). */
export function SimpleTabs() {
  const { lang, t } = useLang();
  const { shown } = useMode();
  const theme = useTheme();
  const current = simpleTabOf(usePathname() ?? '/');
  if (shown !== 'simple') return null;
  return (
    <>
      <div className="simple-glow" aria-hidden="true">
        {SIMPLE_TABS.map(({ key }) => (
          <span key={key} data-tab={key} data-on={key === current} />
        ))}
        {/* What iPhone Safari takes the colour behind the clock from. A new one for each tab and theme: it can miss a change of colour. */}
        <i key={`${current}-${theme}`} data-tab={current} />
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
