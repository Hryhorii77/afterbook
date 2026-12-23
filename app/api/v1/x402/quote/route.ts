import { NextRequest, NextResponse } from 'next/server';
import { withX402 } from '@x402/next';
import { getStock } from '@/lib/stocks/tokens';
import { getBuyQuoter } from '@/lib/market/lotQuote';
import { noMarketReason } from '@/lib/market/noMarket';
import { x402Configured, getX402Server, X402_PAYOUT_ADDRESS, X402_NETWORK, X402_PRICE } from '@/lib/server/x402';
import { bazaarListing, x402Route } from '@/lib/server/x402Discovery';
import { withPrecheck } from '@/lib/server/x402Precheck';
import { unknownParam } from '@/lib/server/x402Routes';
import { limitRead } from '@/lib/server/readGuard';

export const revalidate = 0;

async function handler(request: NextRequest) {
  // Per caller, in memory (2026-12-02): the handler runs after the payment is verified and before it settles, so one
  // signed payment sent many times at once could run many chain reads (review of #254). A 429 isn't charged.
  const limited = limitRead(request, 'agent-quote', 'read');
  if (limited) return limited;
  const { searchParams } = new URL(request.url);
  const bad = unknownParam('quote', searchParams);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  const symbol = searchParams.get('symbol') ?? '';
  const usdcInRaw = searchParams.get('usdcIn') ?? '';

  const stock = getStock(symbol);
  if (!stock) {
    return NextResponse.json({ error: 'unknown symbol' }, { status: 400 });
  }

  const usdcIn = Number(usdcInRaw);
  if (!Number.isFinite(usdcIn) || usdcIn <= 0) {
    return NextResponse.json({ error: 'usdcIn must be a positive number' }, { status: 400 });
  }
  if (usdcIn > 10_000_000) {
    return NextResponse.json({ error: 'usdcIn too large' }, { status: 400 });
  }

  try {
    const quoter = await getBuyQuoter(stock);
    const noPriceReason = await noMarketReason(stock, quoter.state);
    if (noPriceReason) return NextResponse.json({ error: noPriceReason, noPriceReason }, { status: 422 });
    const estimate = quoter.estimate(usdcIn);
    const curve = quoter.curve();
    return NextResponse.json({ symbol: stock.symbol, ...estimate, curve });
  } catch (err) {
    // The cause goes to the server log, not the response (it can name RPC hosts, contract errors).
    console.error('[/api/v1/x402/quote]', err);
    return NextResponse.json({ error: 'quote unavailable' }, { status: 502 });
  }
}

// Same lib/market/lotQuote.ts path /api/quote and the MCP get_quote
// tool already share (and the same 20s pool-state cache) — a third,
// machine-payable caller of an already-shared, already-cached path.
export const GET: (request: NextRequest) => Promise<NextResponse> = x402Configured
  ? withPrecheck('quote', withX402<unknown>(
      handler,
      x402Route('quote', {
        ...bazaarListing('quote'),
        accepts: {
          scheme: 'exact',
          price: X402_PRICE,
          network: X402_NETWORK,
          payTo: X402_PAYOUT_ADDRESS!,
        },
        description: 'Sized USDC-to-share quote (execution price, impact, impact curve) for one of Afterbook\'s tracked stock pools.',
      }),
      getX402Server(),
    ))
  : async () => NextResponse.json({ error: 'x402 tier not configured' }, { status: 503 });
