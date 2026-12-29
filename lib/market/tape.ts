import { STOCKS } from '../stocks/tokens';
import { getSessionInfo, type SessionInfo } from './marketClock';
import { midPriceUsd, poolDepth, readPoolState, MULTIPLIER_ONE } from './quote';
import { recordSample } from './history';
import { recordPriceSample } from './volatility';
import { checkMultiplierChange } from '../stocks/corporateActions';
import { nextEarnings } from '../stocks/earningsDates';
import { sendTelegramMessage } from '../alerts/telegram';
import { isThinPool, withoutPrice } from './liquidity';
import { poolSides, readMarkets } from './noMarket';
import { readFeedPrices, type FeedPrice } from './chainlink';
import { realPriceFields } from './realPrice';

const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const CACHE_TTL_MS = 20_000;

export interface TapeRow {
  symbol: string;
  cashTicker: string;
  name: string;
  /** Best available live cash reference: the regular-session price,
   *  unless the market is in pre-market/after-hours and Yahoo returned a
   *  live extended-hours print, in which case that's used instead. This
   *  is what basisBp is computed against. */
  cashLastUsd: number | null;
  /** Epoch ms of whichever price cashLastUsd holds. */
  cashAsOfMs: number | null;
  /** Which price cashLastUsd actually is — drives the "Cash close" vs
   *  "Cash pre-market"/"Cash after-hours" column label. */
  cashPriceType: 'regular' | 'pre-market' | 'after-hours';
  cashStale: boolean;
  /** Always the regular-session close, regardless of cashPriceType —
   *  unlike cashLastUsd, this never becomes a pre/post-market price.
   *  Gap-hero's "closed Xh Ym ago" duration and its "$X -> $Y" per-card
   *  move are both anchored to this, not to whatever cashLastUsd is
   *  currently showing. */
  closeUsd: number | null;
  /** Epoch ms of the regular-session close instant (verified:
   *  regularMarketTime == currentTradingPeriod.regular.end when the
   *  market isn't live), which is what makes the "closed since" gap math
   *  exact. */
  closeAsOfMs: number | null;
  /** The second source for the real price (lib/market/realPrice.ts). None of the three ever changes the fields above or basisBp. */
  chainlink?: FeedPrice | null;
  sourcesDiffer?: boolean;
  overnight?: FeedPrice | null;
  onchainMidUsd: number | null;
  /** Current pool tick, straight off slot0() — carried through so LP-position
   *  helpers (lib/lp/lots.ts) can tell whether a position is in range without a
   *  second RPC call. */
  tick: number | null;
  basisBp: number | null;
  /** Real pool depth (token.balanceOf(pool)), not the virtual reserves used
   *  for impact math — this is what's actually deployed. */
  depthUsd: number | null;
  /** The USDC side of that depth alone. A one-sided pool (all stock, cents of USDC) can show a large
   *  depthUsd valued at its stale last price while nobody can sell into it (NIOc: $13.8k "depth" on
   *  $0.27 of USDC, 2026-12-09). */
  usdcDepthUsd?: number | null;
  /** The stock side of that depth, at the pool's price. A pool of almost all USDC is one-sided too:
   *  nobody can buy from it. Null, like usdcDepthUsd, when that balance couldn't be read. */
  stockDepthUsd?: number | null;
  /** `isThinPool`: its gap is not a price anyone can trade at. Same rule as the public tape's thinPool. */
  thinPool?: boolean;
  /** The pool is too empty to have a price (lib/market/noMarket.ts): onchainMidUsd and basisBp are null. */
  noMarket?: boolean;
  /** noMarket was only a fallback this time; the depth sample must not record it as known. */
  marketUndecided?: boolean;
  depthShares: number | null;
  /** B20 multiplier as a plain ratio (1.0 = no-op). Not split-only — Base's
   *  own B20 spec has cash dividends reinvested by raising this too, net of
   *  withholding tax and a Coinbase fee. All ten read exactly 1.0 today. */
  multiplier: number | null;
  /** False when the multiplier couldn't be read and 1.0x was assumed: the row then has no onchain price or gap. */
  multiplierRead?: boolean;
  /** USD for one token (not one share) at the pool: right even when shares per token weren't read. Null without a real market. */
  tokenUsd?: number | null;
  /** ISO date (YYYY-MM-DD) of the next earnings report the company has announced, or null when none is known
   *  (not "none soon"). From lib/stocks/earningsDates.ts. */
  nextEarningsDate: string | null;
  /** The day we last looked for that date; null when the check is too old to rely on. */
  earningsCheckedOn?: string | null;
}

export interface TapeResult {
  rows: TapeRow[];
  fetchedAt: number;
  session: SessionInfo;
  error?: string;
}

interface CacheEntry {
  data: TapeRow[];
  fetchedAt: number;
}

// Module-level: survives across requests on a warm Vercel lambda instance,
// and doubles as the "last known good" source when upstreams fail. Shared
// between /api/tape and the share card route (app/card/route.tsx) so both reuse the same
// 20s-fresh data instead of each hitting Yahoo/Base RPC independently.
let cache: CacheEntry | null = null;

interface CashPrice {
  price: number;
  asOfMs: number;
  /** The day's official opening price (the day bar's, so not with `extended`). The night log reads it. */
  openUsd: number | null;
  /** Live extended-hours prints, when Yahoo has them — same response as
   *  the regular fields above, just two more fields off the same fetch.
   *  Only trusted when the app's own session clock says we're actually
   *  in that window (see buildTape) — not gated on Yahoo's own
   *  marketState, so all ten rows stay consistent with each other and
   *  with the rest of the page rather than each ticker's feed lag. */
  preMarketPrice: number | null;
  preMarketAsOfMs: number | null;
  postMarketPrice: number | null;
  postMarketAsOfMs: number | null;
}

function numOrNull(x: unknown): number | null {
  return typeof x === 'number' ? x : null;
}

/** The newest trade after `afterSec` in Yahoo's minute bars (extended hours included), or null.
 *  Only trades from the last 4 hours count: an after-hours session lasts 4 hours, and 8 hours separate
 *  it from the next pre-market, so early pre-market never relabels last night's trade as today's. */
export const EXTENDED_BAR_MAX_AGE_SEC = 4 * 60 * 60;
export function lastBarAfter(result: unknown, afterSec: number, nowSec = Date.now() / 1000): { price: number; asOfMs: number } | null {
  afterSec = Math.max(afterSec, nowSec - EXTENDED_BAR_MAX_AGE_SEC);
  const r = result as { timestamp?: unknown; indicators?: { quote?: { close?: unknown }[] } } | undefined;
  const ts = Array.isArray(r?.timestamp) ? (r.timestamp as unknown[]) : [];
  const closes = Array.isArray(r?.indicators?.quote?.[0]?.close) ? (r.indicators.quote[0].close as unknown[]) : [];
  for (let i = Math.min(ts.length, closes.length) - 1; i >= 0; i--) {
    const t = ts[i];
    const c = closes[i];
    if (typeof t !== 'number' || t <= afterSec) return null;
    if (typeof c === 'number' && c > 0) return { price: c, asOfMs: t * 1000 };
  }
  return null;
}

// `extended` (pre-market or after-hours by the app's own clock): ask for today's minute bars with
// extended hours too. Since about October 2026 Yahoo's chart meta no longer carries
// preMarketPrice/postMarketPrice, so the tape compared after-hours onchain prices with the 4pm close
// and showed an earnings move as a gap (GOOGL 2026-10-28: -1,025 bp against $324.89 while it traded
// $288 after hours). The newest bar after the regular close is the live extended-hours print.
export async function fetchCashPrice(ticker: string, extended = false): Promise<CashPrice | null> {
  const query = extended ? 'interval=1m&range=1d&includePrePost=true' : 'interval=1d&range=1d';
  for (const host of YAHOO_HOSTS) {
    try {
      const res = await fetch(`${host}/v8/finance/chart/${ticker}?${query}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AfterbookTape/1.0)' },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const meta = json?.chart?.result?.[0]?.meta;
      const price = meta?.regularMarketPrice;
      const asOf = meta?.regularMarketTime;
      if (typeof price === 'number' && typeof asOf === 'number') {
        let preMarketPrice = numOrNull(meta?.preMarketPrice);
        let preMarketTime = numOrNull(meta?.preMarketTime);
        let postMarketPrice = numOrNull(meta?.postMarketPrice);
        let postMarketTime = numOrNull(meta?.postMarketTime);
        // Meta fields first (if Yahoo brings them back); else the newest bar after the last close.
        // Which of the two it is (pre or post) is decided by buildTape from the session clock.
        const bar = extended ? lastBarAfter(json?.chart?.result?.[0], asOf) : null;
        if (bar && preMarketPrice == null) [preMarketPrice, preMarketTime] = [bar.price, bar.asOfMs / 1000];
        if (bar && postMarketPrice == null) [postMarketPrice, postMarketTime] = [bar.price, bar.asOfMs / 1000];
        return {
          price,
          asOfMs: asOf * 1000,
          openUsd: extended ? null : numOrNull(json.chart.result[0].indicators?.quote?.[0]?.open?.at?.(-1)),
          preMarketPrice,
          preMarketAsOfMs: preMarketPrice != null && preMarketTime != null ? preMarketTime * 1000 : null,
          postMarketPrice,
          postMarketAsOfMs: postMarketPrice != null && postMarketTime != null ? postMarketTime * 1000 : null,
        };
      }
    } catch {
      // try next host
    }
  }
  return null;
}

const DIFFER_LOG_MS = 10 * 60_000;
const differLogged = new Map<string, number>();
/** At most once per stock every 10 minutes per instance: the tape is rebuilt every 20 seconds. */
function logSourcesDiffer(symbol: string, yahoo: { usd: number; asOfMs: number | null }, feed: FeedPrice): void {
  const now = Date.now();
  if (now - (differLogged.get(symbol) ?? 0) < DIFFER_LOG_MS) return;
  differLogged.set(symbol, now);
  const at = (ms: number | null) => (ms == null ? 'no time' : new Date(ms).toISOString());
  console.warn(`[price check] ${symbol}: Yahoo $${yahoo.usd.toFixed(2)} (${at(yahoo.asOfMs)}), Chainlink $${feed.usd.toFixed(2)} (${at(feed.asOfMs)}), ${((feed.usd / yahoo.usd - 1) * 100).toFixed(2)}% apart`);
}

async function buildTape(): Promise<TapeRow[]> {
  // One session read for the whole build — every row uses the same
  // pre-market/after-hours determination, so the tape can't show some
  // rows on the live extended-hours print and others still on yesterday's
  // close depending on per-ticker Yahoo feed lag.
  const now = new Date();
  const sessionState = getSessionInfo(now).state;
  const feedsRead = readFeedPrices();

  const rows = await Promise.all(
    STOCKS.map(async (stock): Promise<TapeRow> => {
      const [cash, poolState, feeds] = await Promise.all([
        fetchCashPrice(stock.cashTicker, sessionState === 'pre-market' || sessionState === 'after-hours'),
        readPoolState(stock).catch(() => null),
        feedsRead,
      ]);

      let cashRefUsd = cash?.price ?? null;
      let cashRefAsOfMs = cash?.asOfMs ?? null;
      let cashPriceType: TapeRow['cashPriceType'] = 'regular';
      if (sessionState === 'pre-market' && cash?.preMarketPrice != null) {
        cashRefUsd = cash.preMarketPrice;
        cashRefAsOfMs = cash.preMarketAsOfMs;
        cashPriceType = 'pre-market';
      } else if (sessionState === 'after-hours' && cash?.postMarketPrice != null) {
        cashRefUsd = cash.postMarketPrice;
        cashRefAsOfMs = cash.postMarketAsOfMs;
        cashPriceType = 'after-hours';
      }

      const real = realPriceFields(feeds.get(stock.symbol) ?? null, { usd: cashRefUsd, asOfMs: cashRefAsOfMs, type: cashPriceType }, sessionState, now);
      if (real.sourcesDiffer) logSourcesDiffer(stock.symbol, { usd: cashRefUsd!, asOfMs: cashRefAsOfMs }, real.chainlink!);

      const onchainMid = poolState ? midPriceUsd(poolState, stock) : null;
      const basisBp =
        cashRefUsd !== null && onchainMid !== null ? ((onchainMid - cashRefUsd) / cashRefUsd) * 10_000 : null;
      const depth = poolState ? poolDepth(poolState, stock) : null;
      // Unread balances are null, not $0: isLiquid reads null and 0 alike, but the thin flag, the no-market check and
      // Telegram's dust check don't.
      const sides = poolState ? poolSides(poolState, stock) : null;
      const depthUsd = sides?.depthUsd ?? null;
      const usdcDepthUsd = sides?.usdcDepthUsd ?? null;
      const stockDepthUsd = sides?.stockDepthUsd ?? null;

      // Not gated on liquidity — a real split or dividend, and an upcoming
      // earnings date, matter for a thin pool exactly as much as a deep one.
      if (poolState && poolState.multiplierRead !== false) {
        void checkMultiplierChange(stock.symbol, poolState.multiplier, Date.now()).then((change) => {
          if (!change) return;
          const adminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
          if (!adminChatId) return;
          void sendTelegramMessage(
            adminChatId,
            `${stock.symbol} multiplier changed ${change.from.toFixed(4)}x → ${change.to.toFixed(4)}x — likely a dividend reinvestment or split. Verify on-chain.`,
          );
        });
      }
      const earnings = nextEarnings(stock.symbol);

      return {
        symbol: stock.symbol,
        cashTicker: stock.cashTicker,
        name: stock.name,
        cashLastUsd: cashRefUsd,
        cashAsOfMs: cashRefAsOfMs,
        cashPriceType,
        cashStale: false,
        closeUsd: cash?.price ?? null,
        closeAsOfMs: cash?.asOfMs ?? null,
        ...real,
        onchainMidUsd: onchainMid,
        tick: poolState?.tick ?? null,
        basisBp,
        depthUsd,
        usdcDepthUsd,
        stockDepthUsd,
        thinPool: isThinPool({ depthUsd, usdcDepthUsd, stockDepthUsd }),
        depthShares: depth?.stockShares ?? null,
        multiplier: poolState ? Number(poolState.multiplier) / MULTIPLIER_ONE : null,
        multiplierRead: poolState?.multiplierRead,
        // The multiplier, read or assumed, cancels out.
        tokenUsd: poolState && onchainMid !== null ? onchainMid * (Number(poolState.multiplier) / MULTIPLIER_ONE) : null,
        nextEarningsDate: earnings.date,
        earningsCheckedOn: earnings.checkedOn,
      };
    }),
  );
  const { none, undecided } = await readMarkets(
    rows
      .filter((r) => r.onchainMidUsd != null)
      .map((r) => ({ symbol: r.symbol, depthUsd: r.depthUsd, usdcDepthUsd: r.usdcDepthUsd ?? null, stockDepthUsd: r.stockDepthUsd ?? null })),
  );
  return rows.map((r) => ({
    // Shares per token not read: 1.0x was assumed, so a split stock's price would be out by the split. No price is shown instead.
    ...(none.has(r.symbol) ? { ...withoutPrice(r), tokenUsd: null } : { ...r, noMarket: false, ...(r.multiplierRead === false ? { onchainMidUsd: null, basisBp: null } : {}) }),
    ...(undecided.has(r.symbol) ? { marketUndecided: true } : {}),
  }));
}

/** Writes this tape's gap and Aero price history samples. Called only by the 5-minute alerts cron,
 *  so it is one write per stock per 5 minutes however many serverless instances are warm (each
 *  instance sampling on its own traffic used up the Upstash monthly request cap on 2026-10-18).
 *  A thin pool is kept (its gap swings more, and its history matters as much); one without a real market has no price
 *  or gap on its row, so nothing is written for it. */
export async function recordTapeSamples(rows: TapeRow[], now = Date.now()): Promise<void> {
  await Promise.all(
    rows.flatMap((r) => {
      // Shares per token unread: the price then counts one share a token, several times too high for a split stock. Saving it
      // would leave a false spike in the charts and the history for 30 days.
      const unread = r.multiplierRead === false;
      return [recordSample(r.symbol, r.cashStale || unread ? null : r.basisBp, now, r.depthUsd), recordPriceSample(r.symbol, unread ? null : r.onchainMidUsd, now)];
    }),
  );
}

export async function getTape(): Promise<TapeResult> {
  const now = Date.now();

  if (cache && now - cache.fetchedAt < CACHE_TTL_MS) {
    return { rows: cache.data, fetchedAt: cache.fetchedAt, session: getSessionInfo() };
  }

  try {
    const rows = await buildTape();
    // If a symbol's cash price failed live but we have a prior good value,
    // carry it forward marked stale instead of showing a hole in the tape.
    const merged = rows.map((row) => {
      if (row.cashLastUsd !== null) return row;
      const prior = cache?.data.find((r) => r.symbol === row.symbol);
      if (prior?.cashLastUsd != null) {
        return {
          ...row,
          cashLastUsd: prior.cashLastUsd,
          cashAsOfMs: prior.cashAsOfMs,
          cashPriceType: prior.cashPriceType,
          closeUsd: prior.closeUsd,
          closeAsOfMs: prior.closeAsOfMs,
          cashStale: true,
        };
      }
      return row;
    });

    cache = { data: merged, fetchedAt: now };
    return { rows: merged, fetchedAt: now, session: getSessionInfo() };
  } catch (err) {
    if (cache) {
      return {
        rows: cache.data.map((r) => ({ ...r, cashStale: true })),
        fetchedAt: cache.fetchedAt,
        session: getSessionInfo(),
        error: 'live fetch failed, showing last known values',
      };
    }
    throw err;
  }
}
