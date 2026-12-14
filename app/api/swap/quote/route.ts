import { NextRequest, NextResponse } from 'next/server';
import { guardSwapRequest } from '@/lib/swap/swapGuard';
import { parseSwapRequest, SwapError } from '@/lib/swap/swap';
import { quoteSwap } from '@/lib/swap/swapBuild';
import { parseMemeSwapRequest } from '@/lib/swap/memeSwap';

export const revalidate = 0;

// Price preview for the swap panel: what KyberSwap would fill right now, after Afterbook's fee.
// GET ?symbol=NVDAc&side=buy&amountIn=<raw units of the token being sold>[&payWith=ETH (a buy paid with native ETH, amountIn in wei)]
// or, for a meme buy, ?meme=<address>&payWith=USDC|<its stock symbol>&amountIn=<raw units>
export async function GET(request: NextRequest) {
  const refused = await guardSwapRequest(request);
  if (refused) return refused;
  const p = request.nextUrl.searchParams;
  const req = p.has('meme')
    ? await parseMemeSwapRequest({ meme: p.get('meme'), payWith: p.get('payWith'), amountIn: p.get('amountIn') })
    : parseSwapRequest({ symbol: p.get('symbol'), side: p.get('side'), amountIn: p.get('amountIn'), payWith: p.get('payWith') ?? undefined });
  if (typeof req === 'string') return NextResponse.json({ error: req }, { status: 400 });
  try {
    // The same route choice as /api/swap/build (lighter routes), so the review card matches this preview.
    return NextResponse.json(await quoteSwap(req, { lighter: true }));
  } catch (err) {
    return NextResponse.json({ error: err instanceof SwapError ? err.message : 'quote unavailable' }, { status: err instanceof SwapError ? err.status : 502 });
  }
}
