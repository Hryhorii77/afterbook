import type { CbStock } from '../stocks/tokens';
import { marketState, noMarketText } from './liquidity';
import { getRecentDepthSamples, wasNoMarket } from './depthSamples';
import { getCachedPoolState, midPriceUsd, poolDepth, type PoolState } from './quote';

// Which pools are too empty to have a price (NO_MARKET_DEPTH_USD, lib/market/liquidity.ts). Used by the tape, by every
// route that prices a pool itself, and by the swap's buy check, so they can't disagree.

export interface PoolSides {
  symbol: string;
  depthUsd: number | null;
  usdcDepthUsd: number | null;
  stockDepthUsd: number | null;
}

/** A pool's depth and its two sides; null where a balance couldn't be read, never $0. */
export function poolSides(state: PoolState, stock: CbStock): PoolSides {
  const depth = poolDepth(state, stock);
  const usdcRead = state.reservesRead?.usdc !== false;
  const stockRead = state.reservesRead?.stock !== false;
  return {
    symbol: stock.symbol,
    depthUsd: usdcRead || stockRead ? depth.totalUsd : null,
    usdcDepthUsd: usdcRead ? depth.usdcUsd : null,
    stockDepthUsd: stockRead ? depth.stockShares * midPriceUsd(state, stock) : null,
  };
}

const SAMPLES_WAIT_MS = 1_500;

/** The symbols without a real market. Redis is asked (at most once a minute per instance) only when a pool is inside the
 *  margin or couldn't be read; without an answer, one inside the margin stays hidden and an unread one keeps its price. */
export const noMarketSymbols = async (pools: PoolSides[]): Promise<Set<string>> => (await readMarkets(pools)).none;

/** The same, and which symbols were only a fallback (no reading decides and none was recorded): those are saved as
 *  undecided, so one failed read never becomes the state the next checks go by (review, 2026-12-23). */
export async function readMarkets(pools: PoolSides[]): Promise<{ none: Set<string>; undecided: Set<string> }> {
  const states = pools.map((p) => ({ symbol: p.symbol, state: marketState(p) }));
  const out = new Set(states.filter((s) => s.state === 'none').map((s) => s.symbol));
  const open = states.filter((s) => s.state === 'between' || s.state === 'unread');
  const undecided = new Set<string>();
  if (!open.length) return { none: out, undecided };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never[]>((ok) => (timer = setTimeout(() => ok([]), SAMPLES_WAIT_MS)));
  const samples = await Promise.race([getRecentDepthSamples().catch(() => []), late]).finally(() => clearTimeout(timer));
  for (const s of open) {
    const was = wasNoMarket(samples, s.symbol);
    if (was == null) undecided.add(s.symbol);
    if (was ?? s.state === 'between') out.add(s.symbol);
  }
  return { none: out, undecided };
}

/** Why this stock has no price right now, or null when it has a real market. */
export async function noMarketReason(stock: CbStock, state?: PoolState): Promise<string | null> {
  const pool = state ?? (await getCachedPoolState(stock));
  return (await noMarketSymbols([poolSides(pool, stock)])).has(stock.symbol) ? noMarketText(stock.symbol) : null;
}
