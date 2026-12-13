import { NextRequest, NextResponse } from 'next/server';
import { isAddress, getAddress } from 'viem';
import { guardSwapRequest } from '@/lib/swap/swapGuard';
import { parseSwapRequest, SwapError } from '@/lib/swap/swap';
import { buildSwap } from '@/lib/swap/swapBuild';
import { rememberBuiltSwap } from '@/lib/swap/swapLog';
import { parseMemeSwapRequest } from '@/lib/swap/memeSwap';
import { ETH_SWAP_DEADLINE_S } from '@/lib/swap/ethPay';

export const revalidate = 0;

// The swap transaction for the connected wallet, built fresh and checked field by field in
// lib/swap/swap.ts (buildSwap) before it is returned. The browser sends it as is; nothing here signs.
// POST { symbol, side, amountIn, account, source?, slippageBps?, payWith? } (payWith 'ETH': a stock buy paid with native ETH, amountIn in wei; only with no source or 'stock', and only while NEXT_PUBLIC_ETH_BUYS is on) (source: 'basket' for a /build basket leg,
// 'plan' for a swap made from /plan's panel (a buy or a sell), 'rule' for one made from a due run on /rules, 'agent' for a buy from an agent's saved plan link (/plan/<id>), 'telegram' for one from a Telegram /plan link, for the metrics only; slippageBps 10-100, default 50) or, for a meme buy, POST { meme, payWith, amountIn, account, slippageBps? }
export async function POST(request: NextRequest) {
  const refused = await guardSwapRequest(request);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'invalid JSON' }, { status: 400 });
  const req = 'meme' in body ? await parseMemeSwapRequest(body) : parseSwapRequest(body);
  if (typeof req === 'string') return NextResponse.json({ error: req }, { status: 400 });
  if (typeof body.account !== 'string' || !isAddress(body.account)) return NextResponse.json({ error: 'account must be an address' }, { status: 400 });
  // ETH pays only for a plain stock buy (the stock page and the Trade home): never a basket leg, a /rules run, a plan or
  // plan-link buy, whose budgets are in USDC (the panels never offer it there; this refuses a hand-made request too).
  if (req.payWith === 'ETH' && body.source !== undefined && body.source !== 'stock') return NextResponse.json({ error: 'paying with ETH is only for a single stock buy' }, { status: 400 });
  try {
    const account = getAddress(body.account);
    // An ETH buy's transaction expires onchain after ETH_SWAP_DEADLINE_S (USDC swaps keep KyberSwap's ~20 minutes).
    const tx = await buildSwap(req, account, { lighter: true, ...(req.payWith === 'ETH' ? { deadline: Math.floor(Date.now() / 1000) + ETH_SWAP_DEADLINE_S } : {}) });
    const source = req.meme ? 'meme' : body.source === 'basket' ? 'basket' : body.source === 'plan' ? 'plan' : body.source === 'rule' ? 'rule' : body.source === 'agent' ? 'agent' : body.source === 'telegram' ? 'telegram' : 'stock';
    // A plan link's buy carries the plan's id, for its receipts (rememberBuiltSwap keeps only a valid one).
    await rememberBuiltSwap(tx, account, source, typeof body.planId === 'string' ? body.planId : undefined);
    return NextResponse.json(tx);
  } catch (err) {
    return NextResponse.json({ error: err instanceof SwapError ? err.message : 'could not build the swap' }, { status: err instanceof SwapError ? err.status : 502 });
  }
}
