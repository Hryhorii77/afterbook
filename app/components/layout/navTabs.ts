import { getStock } from '@/lib/stocks/tokens';

// Which header tab is the current page (2026-12-10: moved out of SiteHeader.tsx so it can be tested without the
// wallet and React client code). The five tabs themselves (labels, icons) stay in SiteHeader.tsx.
/** Every header tab, in order. SiteHeader's tabs are typed from this, so a new tab must be added here too. */
export const NAV_TAB_HREFS = ['/', '/markets', '/borrow', '/portfolio', '/more'] as const;
export type NavTabHref = (typeof NAV_TAB_HREFS)[number];

/** Other pages that count as each tab, beyond its own path. */
const ALSO: Partial<Record<NavTabHref, (path: string) => boolean>> = {
  // A stock's own page (/NVDAc), today's gap and the stock list are all market views.
  '/markets': (p) => p.startsWith('/today') || p.startsWith('/stocks') || getStock(p.slice(1)) != null,
  // Everything listed on /more.
  '/more': (p) => ['/baskets', '/build', '/memes', '/plan', '/rules', '/traction', '/agents', '/terms'].some((x) => p.startsWith(x)),
};

export function isActiveTab(href: NavTabHref, path: string): boolean {
  if (href === '/') return path === '/';
  return path.startsWith(href) || (ALSO[href]?.(path) ?? false);
}
