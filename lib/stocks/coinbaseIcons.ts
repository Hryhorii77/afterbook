import { getCoinbaseStockList } from './coinbaseListGuard';
import { STOCKS } from './tokens';

// Coinbase's public, keyless tokenized-stock list. Each entry carries the
// issuer-served icon for that token. We read it on the server (cached by
// Next's fetch cache for six hours, served stale while revalidating) and pass
// plain URLs to the browser, so rows never call the API themselves.
export const ICON_HOST = 'https://metadata.coinbase.com/equity_icons/';
// Since 2026-12-16 the list gives each icon as Coinbase's own API path by symbol, which redirects to ICON_HOST.
export const ICON_API_PATH = 'https://api.coinbase.com/v1/tokenized-stocks/images/';

/** The icon URL if it is one of Coinbase's two icon forms: a file on ICON_HOST, or exactly
 *  ICON_API_PATH + this token's own symbol + '.png' (so a record can't point at another token's icon). Else null. */
export function trustedIconUrl(iconUrl: unknown, symbol: unknown): string | null {
  if (typeof iconUrl !== 'string') return null;
  if (iconUrl.startsWith(ICON_HOST) && /^[0-9a-zA-Z_-]+\.(png|svg|webp)$/.test(iconUrl.slice(ICON_HOST.length))) return iconUrl;
  if (typeof symbol === 'string' && /^[A-Za-z0-9.]+$/.test(symbol) && iconUrl === `${ICON_API_PATH}${symbol}.png`) return iconUrl;
  return null;
}

/** Icon URL by underlying cash ticker (e.g. "AAPL"), only for tokens Afterbook tracks.
 *  An entry is used only if its contract address matches the one in lib/stocks/tokens.ts
 *  AND the URL is one of Coinbase's own icon forms (trustedIconUrl), so a wrong or
 *  odd record can never swap in a different token's image or an arbitrary URL.
 *  Any failure returns an empty map and the app keeps its letter tiles. */
// The root layout awaits this on every page, and the list can take several 8-second pages from Coinbase: once it
// held a page for ~30 s (review, 2026-11-25). So the wait is boxed at ICONS_WAIT_MS: past it the page gets the last
// map this instance read (or none: letter tiles) while the read carries on and fills that map for the next page.
const ICONS_WAIT_MS = 1500;
let lastIcons: Record<string, string> | null = null;
let inFlight: Promise<Record<string, string>> | null = null;

export async function getTokenIcons(waitMs = ICONS_WAIT_MS): Promise<Record<string, string>> {
  inFlight ??= readTokenIcons().then((icons) => {
    if (Object.keys(icons).length) lastIcons = icons;
    inFlight = null;
    return icons;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), waitMs)));
  try {
    return (await Promise.race([inFlight, timedOut])) ?? lastIcons ?? {};
  } finally {
    clearTimeout(timer); // icons first: no timer left behind (review of #241)
  }
}

/** Icon URL by cash ticker for the tracked stocks whose list entry has a matching contract address and a trusted URL.
 *  Also used by the daily discover-tokens job to alert when the icons drop out (Coinbase changed the URL form on
 *  2026-12-16 and every logo turned into a letter tile unnoticed). */
export function iconsFromList(tokens: { contract_address?: unknown; icon_url?: unknown; symbol?: unknown }[]): Record<string, string> {
  const byAddress = new Map<string, string>();
  for (const t of tokens) {
    const url = trustedIconUrl(t.icon_url, t.symbol);
    if (typeof t.contract_address === 'string' && url) byAddress.set(t.contract_address.toLowerCase(), url);
  }
  const out: Record<string, string> = {};
  for (const s of STOCKS) {
    const url = byAddress.get(s.tokenAddress.toLowerCase());
    if (url) out[s.cashTicker] = url;
  }
  return out;
}

/** The alert text when fewer than half the tracked stocks get an icon from the list, else null. */
export function iconAlertText(tokens: { contract_address?: unknown; icon_url?: unknown; symbol?: unknown }[]): string | null {
  const have = Object.keys(iconsFromList(tokens)).length;
  if (have * 2 >= STOCKS.length) return null;
  const sample = tokens.find((t) => typeof t.icon_url === 'string')?.icon_url;
  return `Token icons: only ${have} of ${STOCKS.length} tracked stocks get a logo from Coinbase's list, so the site shows letter tiles. Coinbase may have changed the icon URL form${typeof sample === 'string' ? ` (one entry now has ${sample.slice(0, 120)})` : ''}; update trustedIconUrl in lib/stocks/coinbaseIcons.ts and the CSP img-src in middleware.ts.`;
}

async function readTokenIcons(): Promise<Record<string, string>> {
  try {
    return iconsFromList(await getCoinbaseStockList({ next: { revalidate: 6 * 60 * 60 } }));
  } catch {
    return {};
  }
}
