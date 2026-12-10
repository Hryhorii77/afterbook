'use client';

import { useReadContract } from 'wagmi';
import { base } from 'wagmi/chains';
import { TOKEN_ABI } from '@/lib/market/quote';
import { shownRatio } from '@/lib/stocks/shareRatio';
import type { CbStock } from '@/lib/stocks/tokens';

// The token's multiplier() read in the browser, for the swap panel's shares display; the maths and wording are in
// lib/stocks/shareRatio.ts. Display only: nothing built, checked or signed reads it.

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
