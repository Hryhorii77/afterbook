'use client';

import Link from 'next/link';
import { SIMPLE_TABS, type SimpleTab } from '@/lib/mode';
import { useLang } from '../layout/Lang';

const ICONS: Record<SimpleTab, string> = { home: 'M4 11l8-7 8 7v9H4z', stocks: 'M4 17l5-6 4 3 7-8', history: 'M5 6h14M5 12h14M5 18h9' };

/** Simple's bar at the bottom of a phone. Wider screens have the same links in the header (SiteHeader.tsx). */
export function SimpleTabs({ current }: { current: SimpleTab }) {
  const { t } = useLang();
  return (
    <nav className="tab-bar" aria-label={t.header.main}>
      {SIMPLE_TABS.map(({ href, key }) => (
        <Link key={key} href={href} aria-current={key === current ? 'page' : undefined}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={ICONS[key]} />
          </svg>
          <span>{t.simple[key]}</span>
        </Link>
      ))}
    </nav>
  );
}
