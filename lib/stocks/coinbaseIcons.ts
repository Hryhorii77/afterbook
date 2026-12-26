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
 *  odd record can never swap in a different token's image or an arbitrary URL. */
// The root layout awaits this on every page, and the list can take several 8-second pages from Coinbase: once it
// held a page for ~30 s (review, 2026-11-25). So the wait is boxed at ICONS_WAIT_MS: past it, or when the list can't be
// read, the page gets the last map this instance read, or iconsBySymbol, while the read carries on for the next page.
const ICONS_WAIT_MS = 300;
let lastIcons: Record<string, string> | null = null;
let inFlight: Promise<Record<string, string>> | null = null;

/** Coinbase's own icon address for every tracked stock, from its symbol: what the list has given since 2026-12-16. For a server
 *  that hasn't read the list yet: with no icons then, the first page after a start showed letter tiles only (owner, 2026-12-26).
 *  An address that stops working falls back to the letter tile in the browser, and the daily job alerts. */
export const iconsBySymbol = (): Record<string, string> => Object.fromEntries(STOCKS.map((s) => [s.cashTicker, `${ICON_API_PATH}${s.symbol}.png`]));

export async function getTokenIcons(waitMs = ICONS_WAIT_MS): Promise<Record<string, string>> {
  inFlight ??= readTokenIcons().then((icons) => {
    if (Object.keys(icons).length) lastIcons = icons;
    inFlight = null;
    return icons;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), waitMs)));
  try {
    const icons = await Promise.race([inFlight, timedOut]);
    return icons && Object.keys(icons).length ? icons : (lastIcons ?? iconsBySymbol());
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

type ListEntry = { contract_address?: unknown; icon_url?: unknown; symbol?: unknown };

/** Tracked stocks that get no icon from the list, and for the first one the URL its entry gave (if any), so an
 *  alert quotes a URL that was actually rejected. Every tracked stock had an icon on 2026-12-17 (39 of 39). */
export function missingIcons(tokens: ListEntry[]): { missing: string[]; sample: string | null } {
  const have = iconsFromList(tokens);
  const missing = STOCKS.filter((s) => !have[s.cashTicker]);
  const first = missing[0] && tokens.find((t) => typeof t.contract_address === 'string' && t.contract_address.toLowerCase() === missing[0].tokenAddress.toLowerCase());
  return { missing: missing.map((s) => s.symbol), sample: typeof first?.icon_url === 'string' ? first.icon_url : null };
}

const PNG = [0x89, 0x50, 0x4e, 0x47];
const allowedIconUrl = (u: string) => u.startsWith(ICON_HOST) || u.startsWith(ICON_API_PATH);

/** The first `n` bytes of a body, without reading the rest (an unexpectedly large answer is never buffered). */
async function firstBytes(res: Response, n: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(await res.arrayBuffer()).slice(0, n);
  const out = new Uint8Array(n);
  let got = 0;
  try {
    while (got < n) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const take = value.subarray(0, n - got);
      out.set(take, got);
      got += take.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out.slice(0, got);
}

/** One logo, the way a browser would load it, checking every redirect hop: each must stay on a host the CSP's
 *  img-src allows, and the last must answer 200 with a PNG, WebP or SVG. `retry: true` marks a problem worth one
 *  more try (a 5xx, 429, timeout or network error), not a real break. */
async function loadOne(url: string, fetchImpl: typeof fetch): Promise<{ problem: string; retry: boolean } | null> {
  let at = url;
  for (let hop = 0; hop < 4; hop++) {
    let res: Response;
    try {
      res = await fetchImpl(at, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    } catch (err) {
      return { problem: `${url} could not be downloaded (${err instanceof Error ? err.message : 'error'})`, retry: true };
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!next) return { problem: `${url} redirected without a location`, retry: false };
      at = new URL(next, at).toString();
      if (!allowedIconUrl(at)) return { problem: `${url} now redirects to ${at.slice(0, 120)}, which the CSP img-src doesn't allow`, retry: false };
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { problem: `${url} answered ${res.status}`, retry: res.status >= 500 || res.status === 429 };
    }
    const b = await firstBytes(res, 64).catch(() => null);
    if (!b) return { problem: `${url} could not be read`, retry: true };
    const text = new TextDecoder().decode(b);
    const isImage = PNG.every((x, k) => b[k] === x) || (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') || /<svg|<\?xml/.test(text);
    return isImage ? null : { problem: `${url} did not return an image`, retry: false };
  }
  return { problem: `${url} redirected more than 3 times`, retry: false };
}

/** The logos to probe: `n` spread across the list (first, last and evenly between), not only the first few. */
export function probeSample<T>(items: T[], n = 4): T[] {
  if (items.length <= n) return items;
  return [...new Set(Array.from({ length: n }, (_, k) => Math.round((k * (items.length - 1)) / (n - 1))))].map((i) => items[i]);
}

/** Downloads `urls` and returns the first problem, or null when each loads as an image from an allowed host.
 *  A temporary failure (5xx, 429, timeout, network) is retried once after `retryMs`, so a blip doesn't alert.
 *  A URL can pass trustedIconUrl and still 404 or redirect somewhere the page may not load from. */
export async function iconLoadProblem(urls: string[], fetchImpl: typeof fetch = fetch, retryMs = 3000): Promise<string | null> {
  for (const url of urls) {
    let r = await loadOne(url, fetchImpl);
    if (r?.retry) {
      await new Promise((ok) => setTimeout(ok, retryMs));
      r = await loadOne(url, fetchImpl);
    }
    if (r) return r.problem;
  }
  return null;
}

/** The daily job's alert: tracked stocks without a logo, or logos that don't download (iconLoadProblem on a probeSample). `key` names what is broken, so
 *  the same break is sent once and a different one is sent again. Null when every logo is fine. */
export function iconAlert(tokens: ListEntry[], loadProblem: string | null): { text: string; key: string } | null {
  const { missing, sample } = missingIcons(tokens);
  if (!missing.length && !loadProblem) return null;
  const parts: string[] = [];
  if (missing.length) {
    const names = missing.length > 8 ? `${missing.slice(0, 8).join(', ')} and ${missing.length - 8} more` : missing.join(', ');
    parts.push(`${missing.length} of ${STOCKS.length} tracked stocks get no logo from Coinbase's list (${names}), so they show letter tiles.${sample ? ` ${missing[0]}'s entry gives ${sample.slice(0, 120)}.` : ` ${missing[0]} has no icon in the list.`} If Coinbase changed the icon URL form, update trustedIconUrl in lib/stocks/coinbaseIcons.ts and the CSP img-src in middleware.ts.`);
  }
  if (loadProblem) parts.push(`A logo the site would show doesn't load: ${loadProblem}.`);
  return { text: `Token icons: ${parts.join(' ')}`, key: `${missing.join(',')}|${loadProblem ? 'load' : ''}` };
}

async function readTokenIcons(): Promise<Record<string, string>> {
  try {
    return iconsFromList(await getCoinbaseStockList({ next: { revalidate: 6 * 60 * 60 } }));
  } catch {
    return {};
  }
}
