// One clean set of prices for an agent trade (2026-12-17, agents' feedback): the trade answer's quote carries
// KyberSwap's own USD estimates (amountInUsd, amountOutUsd), from its own token prices; an agent mixing them with the
// token amounts or the cash price read a 2 bp trade as about 1.5%. These are Afterbook's numbers, all in one unit:
// USD per share of the real stock (a token is `multiplier` shares), the unit of the tape's cash price and pool mid.
// Display and decision help only: nothing here is checked, signed or sent.
import { USDC, type CbStock } from '../stocks/tokens';
import type { SwapSide } from './swap';

export interface TradePrices {
  unit: 'USD per share of the real stock';
  /** The real stock's price the gap is measured against (the tape's cashUsd): the live regular-session price, or the
   *  latest pre-market or after-hours print, else the last close. Null when it couldn't be read. */
  referencePriceUsd: number | null;
  referenceType: 'regular' | 'pre-market' | 'after-hours' | null;
  /** True when the reference couldn't be refreshed (the premium then means little). */
  referenceStale: boolean;
  /** The stock's own pool's mid price right now. */
  poolMidPriceUsd: number;
  /** The price this trade fills at if it gets the expected amount out: USDC paid or received per share. */
  executionPriceUsd: number;
  /** The worst price the swap accepts (at minAmountOut), when there is one. */
  worstPriceUsd: number | null;
  /** executionPriceUsd against referencePriceUsd, in bp of the trade's value, signed by what it means to you: positive =
   *  worse for you than the real stock's price (a buy above it, a sell below it). Null without a reference. */
  premiumBp: number | null;
  /** executionPriceUsd against poolMidPriceUsd, in bp, same sign rule: what price impact and the pool fee cost. This is
   *  the cost the trade's maxCostBp limits (check.costBp on a built trade). */
  priceImpactBp: number;
  /** Shares of the real stock per token (the token's multiplier). */
  sharesPerToken: number;
}

export interface TradePricesInput {
  stock: Pick<CbStock, 'decimals'>;
  side: SwapSide;
  /** Raw units: USDC for a buy, stock tokens for a sell. */
  amountIn: bigint | string;
  /** Raw units of what comes out: expected. */
  amountOut: bigint | string;
  minAmountOut?: bigint | string | null;
  /** USD per share (midPriceUsd). */
  poolMidPriceUsd: number;
  /** Shares per token (pool state's multiplier / MULTIPLIER_ONE). */
  sharesPerToken: number;
  reference: { priceUsd: number | null; type: TradePrices['referenceType']; stale: boolean } | null;
}

const bp = (x: number) => Math.round(x * 100_000) / 10;

/** Null when the amounts can't give a price (zero shares or USDC). */
export function tradePrices(t: TradePricesInput): TradePrices | null {
  const usdc = (raw: bigint | string) => Number(raw) / 10 ** USDC.decimals;
  const shares = (raw: bigint | string) => (Number(raw) / 10 ** t.stock.decimals) * t.sharesPerToken;
  const priceOf = (out: bigint | string): number | null => {
    const [u, s] = t.side === 'buy' ? [usdc(t.amountIn), shares(out)] : [usdc(out), shares(t.amountIn)];
    return u > 0 && s > 0 && Number.isFinite(u / s) ? u / s : null;
  };
  const exec = priceOf(t.amountOut);
  if (exec == null || !(t.poolMidPriceUsd > 0) || !(t.sharesPerToken > 0)) return null;
  // Worse for you: a buy paying more per share, a sell getting less. Both as the share of the trade's value lost against
  // `ref` (a buy: 1 - ref/exec; a sell: 1 - exec/ref), the same measure as quoteCostBp, so priceImpactBp equals check.costBp.
  const against = (ref: number) => bp(t.side === 'buy' ? 1 - ref / exec : 1 - exec / ref);
  const ref = t.reference?.priceUsd != null && t.reference.priceUsd > 0 ? t.reference.priceUsd : null;
  return {
    unit: 'USD per share of the real stock',
    referencePriceUsd: ref,
    referenceType: ref != null ? (t.reference?.type ?? null) : null,
    referenceStale: Boolean(t.reference?.stale),
    poolMidPriceUsd: t.poolMidPriceUsd,
    executionPriceUsd: exec,
    worstPriceUsd: t.minAmountOut != null && BigInt(t.minAmountOut) > BigInt(0) ? priceOf(t.minAmountOut) : null,
    premiumBp: ref != null ? against(ref) : null,
    priceImpactBp: against(t.poolMidPriceUsd),
    sharesPerToken: t.sharesPerToken,
  };
}
