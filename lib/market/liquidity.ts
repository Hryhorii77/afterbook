// Pure, dependency-free classification helper — deliberately its own module
// (not part of lib/market/tape.ts) so client components can import it without
// pulling lib/market/tape.ts's server-only dependencies (viem, the RPC client) into
// the browser bundle.
//
// A basis reading off a $10k pool swings hundreds of bp on noise alone and
// reads as "the tape is broken" next to a $2M pool's single-digit bp — same
// visual weight, wildly different meaning. Split on real depth rather than a
// hardcoded symbol list so a thin pool automatically graduates once it
// actually has liquidity, instead of needing a code change forever.
//
// $100k wasn't tight enough in practice: `depthUsd` is the pool's total real
// token balance, not liquidity active near the current tick, so a pool can
// clear $100k on stale/off-range positions while still swinging hundreds of
// bp — MSTRc cleared this at ~$965k depth while sitting at +257bp, still
// screaming "broken" in the hero next to single-digit-bp names. $1M is where
// today's ten pools actually split into a calm tier and a still-noisy one.
export const LIQUID_DEPTH_THRESHOLD_USD = 1_000_000;
/** The tape's main list shows every stock with at least this much pool depth (owner, 2026-10-28);
 *  smaller pools sit behind "Show N smaller pools". Display only: "liquid" (the $1M line above)
 *  still decides /today's pick, the thin chip and everything else. With every pool under $1M after
 *  the Aero move, the $1M line alone left the tape showing one stock of 38. */
export const TAPE_MAIN_DEPTH_USD = 250_000;

interface HasDepth {
  depthUsd: number | null;
}

export function isLiquid(row: HasDepth): boolean {
  return row.depthUsd != null && row.depthUsd >= LIQUID_DEPTH_THRESHOLD_USD;
}

/** A pool side worth less than this can't take a trade of any size: under it on the USDC side nobody can
 *  sell into the pool, on the stock side nobody can buy from it. */
export const MIN_USDC_SIDE_USD = 1_000;

interface HasSides {
  depthUsd: number | null;
  usdcDepthUsd?: number | null;
  stockDepthUsd?: number | null;
}

/** Either side of the pool holds under `MIN_USDC_SIDE_USD`, so its price is the last trade's and nobody can
 *  trade at it (NIOc: $13.8k of "depth" on $0.27 of USDC, 2026-12-09). A side that wasn't read (null or
 *  missing) never counts as empty. */
export function isOneSidedPool(row: HasSides): boolean {
  return (row.usdcDepthUsd != null && row.usdcDepthUsd < MIN_USDC_SIDE_USD) || (row.stockDepthUsd != null && row.stockDepthUsd < MIN_USDC_SIDE_USD);
}

/** Its gap is not a price anyone can trade at, so Telegram gap alerts stay quiet on it: the depth couldn't
 *  be read, or the pool is one-sided. Deliberately not the $250k line: real pools just under it (NFLXc,
 *  LLYc, AVGOc at $216-247k on 2026-12-09, gaps within 22 bp) keep alerting (owner, 2026-12-09). */
export function isDustPool(row: HasSides): boolean {
  return row.depthUsd == null || isOneSidedPool(row);
}

/** Its mid price may be stale: the pool holds under `TAPE_MAIN_DEPTH_USD` (the homepage's line), its depth
 *  couldn't be read, or it is one-sided (2026-12-09: NIOc, ARMc, WRDc and ULc showed gaps of hundreds to
 *  thousands of bp on cents of USDC). The `thinPool` flag on the tape and the public tape. Display only:
 *  `isLiquid` (the $1M line for /today, live alerts and Basis Tilt) is unchanged. */
export function isThinPool(row: HasSides): boolean {
  return row.depthUsd == null || row.depthUsd < TAPE_MAIN_DEPTH_USD || isOneSidedPool(row);
}

/** Under this a pool is no market at all: its price is whatever the last tiny trade left, so no price or gap is shown
 *  and it can't be bought (2026-12-23: 18 of 39 pools were under it; WRDc read +154% on a pool of $0). */
export const NO_MARKET_DEPTH_USD = 10_000;
/** Once hidden, a pool needs this much to show a price again, so one sitting near the line doesn't flicker. */
export const NO_MARKET_CLEAR_USD = 15_000;
/** The same margin for a one-sided pool (`MIN_USDC_SIDE_USD`). */
const SIDE_CLEAR_USD = 1_500;

export const NO_MARKET_LABEL = 'No real market yet';

/** Why there is no price, in one sentence. The same words on the site, in refusals and in the API. */
export const noMarketText = (symbol: string) =>
  `No real market yet: ${symbol}’s pool on Base holds under ${dollars(NO_MARKET_DEPTH_USD)}, or almost nothing on one side, so its price and gap would mean nothing`;
const dollars = (n: number) => `$${n.toLocaleString('en-US')}`;

/** 'between' (inside the margin) and 'unread' (a balance couldn't be read) don't decide alone: the last recorded state
 *  does (lib/market/noMarket.ts). An unread balance never makes a pool look empty. */
export function marketState(row: HasSides): 'none' | 'real' | 'between' | 'unread' {
  if (isOneSidedPool(row)) return 'none';
  const unread = row.depthUsd == null || row.usdcDepthUsd === null || row.stockDepthUsd === null;
  const sides = [row.usdcDepthUsd, row.stockDepthUsd].filter((v): v is number => v != null);
  const depth = row.depthUsd ?? 0;
  // Before the depth: the side that was read can be deep while the other, unread, is empty (code review, 2026-12-23).
  if (unread) return 'unread';
  if (depth >= NO_MARKET_CLEAR_USD && sides.every((v) => v >= SIDE_CLEAR_USD)) return 'real';
  return depth < NO_MARKET_DEPTH_USD ? 'none' : 'between';
}

/** A row without its price and gap. Done where the tape is built, so every page, card and API gets it. */
export function withoutPrice<T extends { onchainMidUsd: number | null; basisBp: number | null }>(row: T): T & { noMarket: true } {
  return { ...row, onchainMidUsd: null, basisBp: null, noMarket: true };
}

export function splitByLiquidity<T extends HasDepth>(rows: T[]): { liquid: T[]; thin: T[] } {
  const liquid: T[] = [];
  const thin: T[] = [];
  for (const row of rows) {
    (isLiquid(row) ? liquid : thin).push(row);
  }
  return { liquid, thin };
}
