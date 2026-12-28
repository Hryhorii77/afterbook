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
export const hasSimple = (path: string) => path === '/' || path.startsWith(SIMPLE_STOCK);

/** A stock's Simple page is its own address: `/NVDAc` always opens in Pro, so a link an agent or a person sends (with its
 *  amount and `#execute`) works for everyone. */
const SIMPLE_STOCK = '/simple/';
/** Simple's list of stocks to buy (its Home is `/`). */
export const SIMPLE_STOCKS_PATH = '/simple/stocks';
export const simpleStockPath = (symbol: string) => `${SIMPLE_STOCK}${symbol}`;

/** Where the switch goes from `path`: to the same stock in Pro (or its list of stocks), otherwise to the home page. */
export const switchTarget = (path: string) => (path.startsWith(SIMPLE_STOCK) ? `/${path.slice(SIMPLE_STOCK.length)}` : '/');

/** Which version a page shows. The choice itself isn't changed by visiting a Pro page. */
export const shownMode = (mode: Mode | null, path: string): Mode => (mode === 'simple' && hasSimple(path) ? 'simple' : 'pro');

/** Whether Simple may offer trading, as its screens take it: only a country known not to be the US ('ok'). */
export type SimpleRegion = 'ok' | 'us' | 'unknown';
export const simpleRegion = (geo: { us: boolean; nonUs: boolean }): SimpleRegion => (geo.nonUs ? 'ok' : geo.us ? 'us' : 'unknown');
