'use client';

import { BrandMark } from './BrandMark';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ThemeToggle } from './ThemeToggle';
import { LangToggle, PageLangNote, useLang } from './Lang';
import { ModeSwitch, useMode } from './Mode';
import type { Strings } from '@/lib/i18n/en';
import { NotificationBell } from '../notifications/NotificationBell';
import { SIMPLE_TABS, simpleTabOf } from '@/lib/mode';
import { isActiveTab, NAV_TAB_HREFS, type NavTabHref } from './navTabs';

// Five tabs (owner, 2026-11-03, from an external review): Trade is the home page; Markets holds the
// tape, today's gap, every stock and each stock's page; Borrow the loan markets; Portfolio the
// wallet's positions; More everything else. Desktop shows them in the header; 900px and narrower
// shows the same five in a bar fixed to the bottom of the screen (it replaced the menu panel).

const icon = (d: string) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

// One entry per tab in NAV_TAB_HREFS (navTabs.ts): a Record, so a tab added there doesn't build until it has a label and
// icon here, and the bar shows them in that list's order.
const TAB_LOOK: Record<NavTabHref, { label: keyof Strings['header']; icon: React.ReactNode }> = {
  '/': { label: 'trade', icon: icon('M7 10h13l-4-4M17 14H4l4 4') },
  '/markets': { label: 'markets', icon: icon('M4 19V5M4 19h16M8 15l3-4 3 2 5-6') },
  '/borrow': { label: 'borrow', icon: icon('M12 3v18M17 7.5c0-1.9-2.2-3-5-3s-5 1.1-5 3 2.2 2.6 5 3 5 1.3 5 3.2-2.2 3-5 3-5-1.1-5-3') },
  '/portfolio': { label: 'portfolio', icon: icon('M4 7h16v12H4zM8 7V5h8v2M4 12h16') },
  '/more': { label: 'more', icon: icon('M5 12h.01M12 12h.01M19 12h.01') },
};

const TABS = NAV_TAB_HREFS.map((href) => ({ href, ...TAB_LOOK[href] }));

/** `wallet` is the header's wallet button: the real one (WalletConnectButton) on pages that trade, LightWalletButton on
 *  pages without wallet code. The header itself must never import wallet code (see app/(light)/layout.tsx). */
/** `prefetch={false}` on pages without wallet code: Next prefetches a visible link's page code, and every tab but More
 *  leads to a page with the wallet libraries, which would then download during the light page's own load (2026-12-16). */
export function SiteHeader({ wallet, prefetch }: { wallet: React.ReactNode; prefetch?: false }) {
  const pathname = usePathname() ?? '/';
  const { lang, t: strings } = useLang();
  const text = strings.header;
  // The five tabs are Pro's. Simple has its own three: here on a wide screen, and in its pages' own bar on a phone (SimpleTabs.tsx).
  const { mode, shown, setMode } = useMode();
  const tabs = shown === 'pro' ? TABS : [];
  // Pro's Trade tab opens Pro's home page, also for someone who chose Simple and came here by a link.
  const toPro = (href: NavTabHref) => (href === '/' && mode === 'simple' ? () => setMode('pro') : undefined);

  // Condense into the floating pill after a short scroll (desktop). Different on/off thresholds
  // (32px down, 8px back up) so it doesn't flicker near the edge.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setScrolled((was) => (was ? window.scrollY > 8 : window.scrollY > 32)));
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => {
      window.removeEventListener('scroll', update);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <>
      <header className="site-header" lang={lang} data-scrolled={scrolled}>
        <div className="site-header-inner">
          <Link href="/" className="site-brand" aria-label={text.home} prefetch={prefetch}>
            <BrandMark size={26} />
            <span className="site-brand-text">Afterbook</span>
          </Link>
          <nav className="site-nav" aria-label={text.main}>
            {shown === 'simple' &&
              SIMPLE_TABS.map(({ href, key }) => (
                <Link key={key} href={href} prefetch={prefetch} aria-current={simpleTabOf(pathname) === key ? 'page' : undefined}>
                  {strings.simple[key]}
                </Link>
              ))}
            {tabs.map((t) => (
              <Link key={t.href} href={t.href} prefetch={prefetch} onClick={toPro(t.href)} aria-current={isActiveTab(t.href, pathname) ? 'page' : undefined}>
                {text[t.label]}
              </Link>
            ))}
          </nav>
          <div className="site-header-actions">
            {wallet}
            <NotificationBell />
            <LangToggle />
            <ThemeToggle />
          </div>
        </div>
      </header>
      <PageLangNote />
      <ModeSwitch />
      {tabs.length > 0 && <nav className="tab-bar" aria-label={text.main} lang={lang}>
        {tabs.map((t) => (
          <Link key={t.href} href={t.href} prefetch={prefetch} onClick={toPro(t.href)} aria-current={isActiveTab(t.href, pathname) ? 'page' : undefined}>
            {t.icon}
            <span>{text[t.label]}</span>
          </Link>
        ))}
      </nav>}
    </>
  );
}
