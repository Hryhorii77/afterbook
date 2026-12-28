// Simple and Pro (plan task 6, 2026-12-26). Pro is the whole site as it is; Simple is the beginner's version, built task
// by task. Until Simple is ready for everyone (task 10) it is a preview: with no cookie the site is Pro and shows no
// switch, and opening /simple once turns the preview on in that browser (/simple?off turns it off again).
export type Mode = 'simple' | 'pro';

/** A cookie, not localStorage: the server reads it and sends the right home page at once, like the language. */
export const MODE_COOKIE = 'afterbook-mode';
export const MODE_MAX_AGE = 31_536_000; // a year

/** null: not in the preview, so Pro and no switch. */
export const parseMode = (value: string | null | undefined): Mode | null => (value === 'simple' || value === 'pro' ? value : null);

export const modeCookie = (mode: Mode, secure: boolean) => `${MODE_COOKIE}=${mode}; path=/; max-age=${MODE_MAX_AGE}; samesite=lax${secure ? '; secure' : ''}`;

/** Pages that have a Simple version. Every other page is Pro whatever was chosen, so a Pro or agent link opens as sent. */
export const hasSimple = (path: string) => path === '/' || path === HISTORY_PATH || path.startsWith(SIMPLE_STOCK);

/** A stock's Simple page is its own address: `/NVDAc` always opens in Pro, so a link an agent or a person sends (with its
 *  amount and `#execute`) works for everyone. */
const SIMPLE_STOCK = '/simple/';
/** Simple's list of stocks to buy (its Home is `/`). */
export const SIMPLE_STOCKS_PATH = '/simple/stocks';
/** The wallet's trades (plan task 29). Pro has no such list: its nearest page is /portfolio. */
export const HISTORY_PATH = '/history';
/** Simple's own pages, in order: the bar at the bottom of a phone and the links in the header. `key`: its name in `t.simple`. */
export const SIMPLE_TABS = [
  { href: '/', key: 'home' },
  { href: SIMPLE_STOCKS_PATH, key: 'stocks' },
  { href: HISTORY_PATH, key: 'history' },
] as const;
export type SimpleTab = (typeof SIMPLE_TABS)[number]['key'];
/** The tab a Simple page belongs to: a stock's page is under Stocks. */
export const simpleTabOf = (path: string): SimpleTab => (path === HISTORY_PATH ? 'history' : path.startsWith(SIMPLE_STOCK) ? 'stocks' : 'home');
export const simpleStockPath = (symbol: string) => `${SIMPLE_STOCK}${symbol}`;

/** Where the switch goes from `path`: to the same stock in Pro (or its list of stocks), from History to the wallet's page, otherwise to the home page. */
export const switchTarget = (path: string) => (path === HISTORY_PATH ? '/portfolio' : path.startsWith(SIMPLE_STOCK) ? `/${path.slice(SIMPLE_STOCK.length)}` : '/');

/** Which version a page shows. The choice itself isn't changed by visiting a Pro page. */
export const shownMode = (mode: Mode | null, path: string): Mode => (mode === 'simple' && hasSimple(path) ? 'simple' : 'pro');

/** Whether Simple may offer trading, as its screens take it: only a country known not to be the US ('ok'). */
export type SimpleRegion = 'ok' | 'us' | 'unknown';
export const simpleRegion = (geo: { us: boolean; nonUs: boolean }): SimpleRegion => (geo.nonUs ? 'ok' : geo.us ? 'us' : 'unknown');
