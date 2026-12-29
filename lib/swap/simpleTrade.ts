import { USDC, type CbStock } from '../stocks/tokens';
import type { TapeRow } from '../market/tape';
import { usd } from '../format';
import { stockReference } from '../market/stockReference';
import { sourcesDiffer, stockMoved } from '../market/realPrice';
import { PLAN_DEFAULTS } from '../agent/limits';
import type { StockPriceKind } from '../i18n/en';
import { MAX_SWAP_USD } from './swapConstants';
import type { SwapQuote } from './swap';

// The amounts and plain words of Simple's Buy and Sell (app/components/simple/SimpleSwap.tsx). Display and form limits
// only: nothing here builds, checks or signs a swap, and the server's and the browser's own checks don't read it. Pure.

/** The smallest buy Simple offers (owner, 2026-12-28; $5 before): under it the network fee can cost too much of the buy. */
export const SIMPLE_MIN_BUY_USD = 0.1;
const BUY_CHOICES = [0.5, 1, 5];

/** The amounts to tap: $0.50, $1 and $5 when there is enough, and all there is, to the cent. `spendableCents` is what the
 *  wallet can spend now, undefined while it is unread. */
export function buyChoices(spendableCents: number | undefined): { picks: number[]; all: number | null } {
  if (spendableCents === undefined) return { picks: BUY_CHOICES, all: null };
  const cents = Math.min(spendableCents, MAX_SWAP_USD * 100);
  if (cents < SIMPLE_MIN_BUY_USD * 100) return { picks: [], all: null };
  return { picks: BUY_CHOICES.filter((usd) => usd * 100 <= cents), all: cents / 100 };
}

/** The part of a holding a sell choice stands for; 100 is exactly all of it. */
export const sellPart = (balance: bigint, percent: number): bigint => (balance * BigInt(percent)) / BigInt(100);

/** Raw units worth `dollars` at `unitUsd` a unit (a token, an ETH), rounded down; null for an empty or zero amount. */
export function rawForUsd(dollars: string, unitUsd: number, decimals: number): bigint | null {
  const raw = Math.floor((Number(dollars) / unitUsd) * 10 ** decimals);
  return raw > 0 && Number.isFinite(raw) ? BigInt(raw) : null;
}

/** What raw units are worth, as whole cents, rounded down. */
export const centsOf = (raw: bigint, unitUsd: number, decimals: number): number => Math.floor((Number(raw) / 10 ** decimals) * unitUsd * 100 * (1 + 1e-12));

/** What raw units are worth in dollars, as the box and the balance show it: rounded down to the cent, and under $1 to a
 *  hundredth of a cent, where a cent is too coarse ($0.0999 is not $0.09). */
export function dollarsOf(raw: bigint, unitUsd: number, decimals: number): string {
  const cents = centsOf(raw, unitUsd, decimals);
  if (cents >= 100) return (cents / 100).toFixed(2);
  return (centsOf(raw, unitUsd * 100, decimals) / 10_000).toFixed(4).replace(/0{1,2}$/, '');
}

/** The tokens to sell for a typed dollar amount. All the holding's dollars mean exactly all of it, so no dust stays behind;
 *  more than that comes back as more than the balance. Under $1 a cent is too much to round over, so there it is anything
 *  within 0.5%: the price moves between reading the balance and typing it. */
export function sellForUsd(dollars: string, tokenUsd: number, balance: bigint, decimals: number): bigint | null {
  const raw = rawForUsd(dollars, tokenUsd, decimals);
  if (raw === null) return null;
  const all = Number(dollars) < 1 ? !offTyped(balance, dollars, tokenUsd, decimals) : Math.round(Number(dollars) * 100) === centsOf(balance, tokenUsd, decimals);
  return all ? balance : raw;
}

/** The price has moved enough since `raw` was worked out (0.5%) that it no longer stands for the dollars typed. */
export const offTyped = (raw: bigint, dollars: string, unitUsd: number, decimals: number): boolean =>
  Math.abs(((Number(raw) / 10 ** decimals) * unitUsd) / Number(dollars) - 1) > 0.005;

/** Shares per token when it is known: a wallet counts tokens, people count shares (after a split one token is several). */
export const sharesPerToken = (row: TapeRow): number | null => (row.multiplierRead === false ? null : row.multiplier);

/** A share's price on Base as Simple shows it. Null when shares per token couldn't be read: the tape's price then counts one
 *  share a token, which for a split stock (SNDKc, 8-for-1) is eight times too high. */
export const sharePrice = (row: TapeRow): number | null => (sharesPerToken(row) == null ? null : row.onchainMidUsd);

const units = (raw: string | bigint, decimals: number) => Number(raw) / 10 ** decimals;

export function sharesOf(raw: string | bigint, stock: Pick<CbStock, 'decimals'>, row: TapeRow): number | null {
  const per = sharesPerToken(row);
  return per == null ? null : units(raw, stock.decimals) * per;
}

/** A number of shares, always rounded down, so "At least" never promises more than the swap enforces: four digits that
 *  count under one share, four decimals under ten, else two. */
export function sharesFigure(n: number): string {
  if (n > 0 && n < 1e-8) return '<0.00000001';
  const digits = n >= 10 ? 2 : n >= 1 || n <= 0 ? 4 : Math.min(8, 3 - Math.floor(Math.log10(n)));
  const scale = 10 ** digits;
  // The tiny nudge only undoes float noise (0.29 * 100 is 28.999…).
  return (Math.floor(n * scale * (1 + 1e-12)) / scale).toLocaleString('en-US', { maximumFractionDigits: digits });
}

/** Money held, in whole cents, rounded down (what a finished trade paid or brought in is `tradeCents`). Under two cents it keeps two digits
 *  that count ("$0.015", "$0.0043"; owner, 2026-12-29: a number, not "Less than 1 cent"), down to USDC's millionth of a dollar.
 *  Amounts being typed or traded keep `dollarsOf`'s hundredths of a cent. */
export const centsText = (n: number): string => {
  if (!(n > 0) || n >= 0.02 - 1e-9) return usd(Math.floor(Math.max(0, n) * 100 + 1e-6) / 100);
  if (n < 1e-6 * (1 - 1e-9)) return '<$0.000001';
  const digits = Math.min(6, 1 - Math.floor(Math.log10(n * (1 + 1e-9))));
  const scale = 10 ** digits;
  // The nudge only undoes float noise, as above.
  return `$${(Math.floor(n * scale * (1 + 1e-9)) / scale).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits })}`;
};

/** What a finished trade paid or brought in, on the Done screen and in History: to the nearest cent, so a sale doesn't look a cent
 *  worse than its buy; under two cents as `centsText`. */
export const tradeCents = (n: number): string => centsText(n >= 0.02 ? Math.round(n * 100) / 100 : n);

/** Raw USDC as dollars, rounded down as `dollarsOf` does. */
export const usdcFigure = (raw: string | bigint): string =>
  BigInt(raw) < BigInt(10 ** USDC.decimals) ? `$${dollarsOf(BigInt(raw), 1, USDC.decimals)}` : usd(Number(BigInt(raw) / BigInt(10 ** (USDC.decimals - 2))) / 100);

/** What the trade costs in dollars: what is lost against the price on screen (the pool's fee and the push on its price),
 *  plus the network fee: `minFeeUsd` when the wallet's own fee is higher than the gas. Null without a price to compare with. */
export function tradeCostUsd(quote: Pick<SwapQuote, 'side' | 'amountIn' | 'amountOut' | 'gasUsd' | 'payWith' | 'amountInUsd'>, stock: Pick<CbStock, 'decimals'>, row: TapeRow, minFeeUsd = 0): number | null {
  const shares = sharesOf(quote.side === 'buy' ? quote.amountOut : quote.amountIn, stock, row);
  const price = sharePrice(row);
  if (shares == null || price == null) return null;
  // `paidUsd`: an ETH buy's dollars are at the checked ETH price.
  const usdc = quote.side === 'buy' ? paidUsd(quote) : units(quote.amountOut, USDC.decimals);
  const worth = shares * price;
  return Math.max(0, quote.side === 'buy' ? usdc - worth : worth - usdc) + tradeFeeUsd(quote, minFeeUsd);
}

/** The network fee alone: all that is known of the cost without a price to compare with. */
export const tradeFeeUsd = (quote: Pick<SwapQuote, 'gasUsd'>, minFeeUsd: number) => Math.max(quote.gasUsd, minFeeUsd);

const paidUsd = (quote: Pick<SwapQuote, 'amountIn' | 'payWith' | 'amountInUsd'>) => (quote.payWith === 'ETH' ? quote.amountInUsd : units(quote.amountIn, USDC.decimals));

/** What Base Account takes for a transaction when it pays the fee in USDC, rounded up: 0.57 and 0.71 cents in the owner's
 *  trades of 2026-12-28 (1-2 cents on 2026-11-24), more than the gas a quote counts. With no USDC it paid the gas itself, in
 *  ETH: about half a cent. */
export const BASE_ACCOUNT_FEE_USD = 0.01;

/** The cost as a share of what a buy pays or a sale brings in, when it is over 3% and has to be said in words; else null. */
export function highCostShare(quote: Pick<SwapQuote, 'side' | 'amountIn' | 'amountOut' | 'payWith' | 'amountInUsd'>, costUsd: number | null): string | null {
  const share = costUsd != null ? costUsd / (quote.side === 'buy' ? paidUsd(quote) : units(quote.amountOut, USDC.decimals)) : 0;
  return share > 0.03 && Number.isFinite(share) ? `${(share * 100).toFixed(share < 0.0995 ? 1 : 0)}%` : null;
}

export interface PriceCheck {
  /** Within the plan's own premium limit (0.5%) either way is fair. Against the night price, which is only approximate, it
   *  is 'about': the same, but never called fair. */
  verdict: 'fair' | 'about' | 'more' | 'less';
  /** The same share's price on the US market, and what that price is. */
  refUsd: number;
  kind: StockPriceKind;
  /** The difference between the two prices as shown, in cents: positive when it costs more here. */
  cents: number;
}

/** The price here against the same share on the US market, in place of Pro's gap. Null when there is nothing
 *  to compare, when the two sources of the real price disagree (sourcesDiffer), or when it would say fair or cheaper against an
 *  old price while the plan makes the same buy wait (stockMoved). */
export function priceCheck(row: TapeRow, state: string): PriceCheck | null {
  const { usd: refUsd, kind } = stockReference(row, state);
  const price = sharePrice(row);
  if (price == null || refUsd == null || !(refUsd > 0) || row.cashStale || sourcesDiffer(row, state)) return null;
  const bp = (price / refUsd - 1) * 10_000;
  const verdict = Math.abs(bp) <= PLAN_DEFAULTS.maxPremiumBp ? (kind === 'overnight' ? 'about' : 'fair') : bp > 0 ? 'more' : 'less';
  if (verdict !== 'more' && stockMoved(row, state)) return null;
  return { verdict, refUsd, kind, cents: Math.round(price * 100) - Math.round(refUsd * 100) };
}
