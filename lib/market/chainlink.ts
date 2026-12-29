// Chainlink's price for the real stock, the second source beside Yahoo (2026-12-29). A feed holds the TOKEN's price (one
// share x the token's multiplier) from Chainlink's own 24/5 stock data, not from a pool on Base, so it is divided by the
// multiplier here. It moves only when the price moved 0.5% (or once a day), so it is never used for the exact gap: it
// checks Yahoo while the US market is open, and is the reference at night, when Yahoo has nothing newer than the close
// (lib/market/realPrice.ts decides both). Read with the tape, in one multicall, and cached with it.
import { parseAbi } from 'viem';
import { getStock } from '../stocks/tokens';
import { getClient } from './quote';

/** Coinbase's list (https://api.coinbase.com/v1/tokenized-stocks/nav-feeds), the ones for stocks we track. Each one's
 *  description() ("Coinbase NVDA / USD") and decimals() (8) were read on Base on 2026-12-29. The other tracked stocks have none. */
export const CHAINLINK_FEEDS: Record<string, `0x${string}`> = {
  ANTc: '0xeEDc7412E991a3F2BD693eb2aC7fB0F27d4660dA',
  TSLAc: '0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4',
  GOOGLc: '0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2',
  SNDKc: '0x388b0dC46C0Fb05A74BeE0994fa5b02c6Fcca2eA',
  MSTRc: '0xB3cE282CD188b35DA0E38D8Bc7d58e33173D202a',
  NVDAc: '0x04689a41629776563E6822F76f2e57D148d28513',
  SPCXc: '0x6A634B235903C4ad6376892180d6fF8612e3Fa68',
  METAc: '0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D',
  MSFTc: '0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c',
  AAPLc: '0x787f13dEa48Db0897CbCDD985de77809D837F988',
  AMZNc: '0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295',
};
export const FEED_DECIMALS = 8;

/** Coinbase's registry: a token's multiplier and whether its feed is paused (a split or a dividend being applied: the feed
 *  then holds its last value, which must not be divided by the new multiplier). Read together, so the two always match. */
export const FEED_REGISTRY = '0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD' as const;

const FEED_ABI = parseAbi(['function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)']);
const REGISTRY_ABI = parseAbi(['function getOracleParams(address token) view returns (uint256 multiplier, bool paused)']);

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

/** Every feed's price per share, by symbol. A stock is missing when it has no feed, its feed is paused, or it couldn't be
 *  read: the tape is then exactly what it was without Chainlink. Never throws. */
export async function readFeedPrices(): Promise<Map<string, FeedPrice>> {
  const out = new Map<string, FeedPrice>();
  const feeds = Object.entries(CHAINLINK_FEEDS).flatMap(([symbol, feed]) => {
    const stock = getStock(symbol);
    return stock ? [{ symbol, feed, token: stock.tokenAddress }] : [];
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = getClient().multicall({
      contracts: feeds.flatMap((f) => [
        { address: f.feed, abi: FEED_ABI, functionName: 'latestRoundData' as const },
        { address: FEED_REGISTRY, abi: REGISTRY_ABI, functionName: 'getOracleParams' as const, args: [f.token] as const },
      ]),
      allowFailure: true,
    });
    const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('timed out')), WAIT_MS)));
    const results = await Promise.race([read, late]);
    feeds.forEach((f, i) => {
      const round = results[2 * i];
      const params = results[2 * i + 1];
      if (round?.status !== 'success' || params?.status !== 'success') return;
      const [, answer, , updatedAt] = round.result as readonly [bigint, bigint, bigint, bigint, bigint];
      const [multiplier, paused] = params.result as readonly [bigint, boolean];
      const price = feedPrice(answer, updatedAt, multiplier, paused);
      if (price) out.set(f.symbol, price);
    });
  } catch (err) {
    console.error('[chainlink] feeds not read:', err instanceof Error ? err.message.split('\n')[0] : err);
  } finally {
    clearTimeout(timer);
  }
  return out;
}
