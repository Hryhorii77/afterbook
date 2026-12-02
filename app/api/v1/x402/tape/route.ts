import { NextRequest, NextResponse } from 'next/server';
import { withX402 } from '@x402/next';
import { getTape } from '@/lib/market/tape';
import { toPublicTape } from '@/lib/market/publicTape';
import { x402Configured, getX402Server, X402_PAYOUT_ADDRESS, X402_NETWORK, X402_PRICE } from '@/lib/server/x402';
import { bazaarListing, x402Route } from '@/lib/server/x402Discovery';
import { unknownParam } from '@/lib/server/x402Routes';

export const revalidate = 0;

async function handler(request: NextRequest) {
  const bad = unknownParam('tape', request.nextUrl.searchParams);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  const tape = await getTape();
  return NextResponse.json(toPublicTape(tape));
}

// Same shared public shape /api/v1/tape and the MCP get_tape tool already
// use — this is a third, machine-payable way to reach it. No API key, no
// rate limiter: payment itself is the throttle.
export const GET: (request: NextRequest) => Promise<NextResponse> = x402Configured
  ? withX402<unknown>(
      handler,
      x402Route('tape', {
        ...bazaarListing('tape'),
        accepts: {
          scheme: 'exact',
          price: X402_PRICE,
          network: X402_NETWORK,
          payTo: X402_PAYOUT_ADDRESS!,
        },
        description:
          "Live cash-vs-onchain (Aero) basis, mid price, and pool depth for Afterbook's tracked tokenized-stock pools on Base.",
      }),
      getX402Server(),
    )
  : async () => NextResponse.json({ error: 'x402 tier not configured' }, { status: 503 });
