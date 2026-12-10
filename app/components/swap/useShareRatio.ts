'use client';

import { formatUnits } from 'viem';
import { useReadContract } from 'wagmi';
import { base } from 'wagmi/chains';
import { TOKEN_ABI, MULTIPLIER_ONE } from '@/lib/market/quote';
import type { CbStock } from '@/lib/stocks/tokens';

// Shares per token for the swap panel's display (2026-12-10). Afterbook's prices are per share (the pool's price
// divided by the B20 multiplier), but a wallet holds tokens: after a split one token stands for several shares (SNDKc:
// 8), so "$91.36" next to "About 0.6048 SNDKc" for $442 looked wrong. Display only: nothing built, checked or signed
// reads this. A ratio within 5% of 1 (reinvested dividends drift it to ~1.0005) isn't shown.

/** Shown only when one token is a clearly different number of shares than one. */
const SHOW_FROM = 0.05;

/** Shares per token, from the token's own multiplier(), or null while unread or close to 1. */
export function useShareRatio(stock: CbStock): number | null {
  const { data } = useReadContract({
    address: stock.tokenAddress,
    abi: TOKEN_ABI,
    functionName: 'multiplier',
    chainId: base.id,
    query: { staleTime: 5 * 60_000 },
  });
  return data == null ? null : shownRatio(data);
}

/** The multiplier as shares per token, or null when it is close enough to 1 not to show. */
export function shownRatio(multiplier: bigint): number | null {
  const ratio = Number(multiplier) / MULTIPLIER_ONE;
  return Number.isFinite(ratio) && ratio > 0 && Math.abs(ratio - 1) >= SHOW_FROM ? ratio : null;
}

/** "4.84 SNDK shares" for a raw token amount; "<0.0001" for dust that would round to 0. */
export function sharesText(raw: string | bigint, decimals: number, ratio: number, cashTicker: string): string {
  const n = Number(formatUnits(BigInt(raw), decimals)) * ratio;
  const num = n > 0 && n < 0.0001 ? '<0.0001' : n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 4 : 2 });
  return `${num} ${cashTicker} ${n === 1 ? 'share' : 'shares'}`;
}

/** The token's value from the quote on screen (its USD value ÷ its tokens, as KyberSwap values the trade), so it is
 *  live and never typed in; null without a usable quote. Not ratio × a per-share price: the panel has no per-share
 *  field, and the quote is what the person is about to trade at. With a swap fee on, a buy's value is after the fee,
 *  so it would read a little under ratio × the share price (the fee is 0 today). */
export function perTokenUsd(tokensRaw: string | bigint, decimals: number, usdValue: number): number | null {
  const tokens = Number(formatUnits(BigInt(tokensRaw), decimals));
  return tokens > 0 && Number.isFinite(usdValue) && usdValue > 0 ? usdValue / tokens : null;
}

/** The token's value from a quote, only if the quote is for the side on screen (switching sides clears the old quote in
 *  an effect, so one render can still hold it): buy, what you get; sell, what you sell. */
export function quoteTokenUsd(
  quote: { side: 'buy' | 'sell'; amountIn: string; amountOut: string; amountInUsd: number; amountOutUsd: number } | null | undefined,
  side: 'buy' | 'sell',
  decimals: number,
): number | null {
  if (!quote || quote.side !== side) return null;
  return side === 'buy' ? perTokenUsd(quote.amountOut, decimals, quote.amountOutUsd) : perTokenUsd(quote.amountIn, decimals, quote.amountInUsd);
}

/** The stock page's ratio sentence after "1 SNDKc stands for 8 SNDK shares (multiplier(), read live…)": it names
 *  dividends and splits only when the history lists one for this stock (2026-12-10: it used to blame "a past split
 *  or reinvested dividend" on SNDKc, whose history has none). */
export const ratioLineEnd = (hasCorporateActions: boolean) =>
  hasCorporateActions ? '; the dividends and splits that changed it are listed on this page.' : '.';

/** The one-line explanation, or null when there is nothing to explain (ratio near 1 or unread) or no quote yet. */
export function shareNoteText(ratio: number | null, symbol: string, cashTicker: string, tokenUsd: number | null): string | null {
  if (ratio == null || tokenUsd == null) return null;
  const digits = tokenUsd >= 1000 ? 0 : 2;
  const price = tokenUsd.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `1 ${symbol} stands for ${ratioText(ratio)} ${cashTicker} shares (≈ ${price} a token at this quote). Prices here are per share.`;
}

/** "8" or "1.5": shares per token for the one-line explanation. */
export const ratioText = (ratio: number) => ratio.toLocaleString('en-US', { maximumFractionDigits: 4 });
