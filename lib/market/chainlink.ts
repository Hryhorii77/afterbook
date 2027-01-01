// Chainlink's price for the real stock, the second source beside Yahoo (2026-12-29). A feed holds the TOKEN's price (one
// share x the token's multiplier) from Chainlink's own 24/5 stock data, not from a pool on Base, so it is divided by the
// multiplier here. It moves only when the price moved 0.5% (or once a day), so it is never used for the exact gap: it
// checks Yahoo while the US market is open, and is the reference at night, when Yahoo has nothing newer than the close
// (lib/market/realPrice.ts decides both). Read with the tape, in one multicall, and cached with it.
import { getStock } from '../stocks/tokens';
import { CHAINLINK_FEEDS, FEED_ABI, FEED_REGISTRY, REGISTRY_ABI } from './chainlinkFeeds';
import { getClient } from './quote';

export { CHAINLINK_FEEDS, FEED_REGISTRY };

export const FEED_DECIMALS = 8;

export interface FeedPrice {
  /** USD for one share of the real stock. */
  usd: number;
  /** When the feed last changed. Old alone is not a fault: the price may just not have moved 0.5%. */
  asOfMs: number;
}

/** One share's price from a feed's answer, or null when there is nothing to use: paused, zero (Chainlink warns of zeros out
 *  of hours) or no multiplier. */
export function feedPrice(answer: bigint, updatedAt: bigint, multiplier: bigint, paused: boolean): FeedPrice | null {
  if (paused || answer <= BigInt(0) || multiplier <= BigInt(0) || updatedAt <= BigInt(0)) return null;
  return { usd: Number(answer) / 10 ** FEED_DECIMALS / (Number(multiplier) / 1e18), asOfMs: Number(updatedAt) * 1000 };
}

/** The tape never waits longer than this for the second source (a read takes about 0.2-0.4 s). Well under what the trade
 *  prices (2 s) and the paid live gaps (3 s) wait for the tape, so a hanging feed can't empty those (review, 2026-12-29). */
const WAIT_MS = 1_000;

/** A price that can't be read now is the last one read, for this long: a few tape builds (one every 20 s), so one slow answer
 *  changes nothing. Measured from when it was asked for. */
export const KEEP_MS = 2 * 60_000;
/** Builds in a row on this server with no price at all before it is an error in the log and not a warning. */
const FAILS_FOR_ERROR = 3;

/** Per stock, the last answer: its price, or null when the feed itself said there is none (paused, zero). */
const last = new Map<string, { price: FeedPrice | null; at: number; read: number }>();
let reads = 0;
let failsInARow = 0;

/** Every feed's price per share, by symbol. One that can't be read keeps its last price for KEEP_MS; an answer that comes after
 *  WAIT_MS is kept for the next build. A stock is missing when it has no feed, its feed is paused, or it couldn't be read for longer:
 *  the tape is then exactly what it was without Chainlink. Never throws. */
export async function readFeedPrices(): Promise<Map<string, FeedPrice>> {
  const feeds = Object.entries(CHAINLINK_FEEDS).flatMap(([symbol, feed]) => {
    const stock = getStock(symbol);
    return stock ? [{ symbol, feed, token: stock.tokenAddress }] : [];
  });
  const read = ++reads;
  const at = Date.now();
  let problem: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ask = async () => {
    const results = await getClient().multicall({
      contracts: feeds.flatMap((f) => [
        { address: f.feed, abi: FEED_ABI, functionName: 'latestRoundData' as const },
        { address: FEED_REGISTRY, abi: REGISTRY_ABI, functionName: 'getOracleParams' as const, args: [f.token] as const },
      ]),
      allowFailure: true,
    });
    let answered = 0;
    feeds.forEach((f, i) => {
      const round = results[2 * i]?.status === 'success' ? (results[2 * i].result as readonly [bigint, bigint, bigint, bigint, bigint]) : null;
      const params = results[2 * i + 1]?.status === 'success' ? (results[2 * i + 1].result as readonly [bigint, boolean]) : null;
      // Either one alone can say there is no price (paused, zero): that must drop the kept one even when the other wasn't read.
      const none = params?.[1] === true || (params != null && params[0] <= BigInt(0)) || (round != null && round[1] <= BigInt(0));
      if (!none && !(round && params)) return;
      answered++;
      // A slow answer must not replace one asked for after it.
      if ((last.get(f.symbol)?.read ?? 0) > read) return;
      last.set(f.symbol, { price: round && params ? feedPrice(round[1], round[3], params[0], params[1]) : null, at, read });
    });
    // viem doesn't throw when the node is down: it marks every call as failed.
    if (!answered) throw new Error('no feed answered');
  };
  try {
    await Promise.race([ask(), new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('timed out')), WAIT_MS)))]);
  } catch (err) {
    problem = err instanceof Error ? err.message.split('\n')[0] : String(err);
  } finally {
    clearTimeout(timer);
  }

  const now = Date.now();
  const out = new Map<string, FeedPrice>();
  let known = 0;
  for (const { symbol } of feeds) {
    const l = last.get(symbol);
    if (!l || now < l.at || now - l.at > KEEP_MS) continue;
    known++;
    if (l.price) out.set(symbol, l.price);
  }
  failsInARow = known ? 0 : failsInARow + 1;
  if (problem) {
    const lasting = failsInARow >= FAILS_FOR_ERROR;
    console[lasting ? 'error' : 'warn'](`[chainlink] feeds not read: ${problem}${known ? '; using the last prices' : lasting ? `; none for ${failsInARow} reads in a row` : ''}`);
  }
  return out;
}
