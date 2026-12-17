// GET /api/v1/trade-check: the free trade check (2026-12-17). Everything the paid /api/v1/x402/trade checks before it
// asks KyberSwap for a route, for free: the trade plan on a buy (gap, earnings, cost, size), the $1 minimum and $25k cap,
// the stock's own pool's simulated fill within maxCostBp, a sell's 10%-of-pool cap and, when `account` is given, the
// wallet's balance (with the paid call's fee kept) and ETH for gas. lib/swap/agentTradeCheck.ts. Read-only: no
// transaction, no KyberSwap call, no payment. A refusal is an answer (200, pass: false, tradeStatus says what the paid
// route would answer); a bad call is a 400; a failed read a 502 or 503.
import { NextRequest, NextResponse } from 'next/server';
import { checkAgentTrade } from '@/lib/swap/agentTradeCheck';
import { X402_DISCOVERY } from '@/lib/server/x402Routes';
import { limitRead } from '@/lib/server/readGuard';

export const revalidate = 0;
export const maxDuration = 30;

/** The paid route's parameters, less the declaration (nothing here can be signed), plus the wallet to check. */
const ALLOWED = [...Object.keys(X402_DISCOVERY.trade.properties).filter((k) => k !== 'notUsPerson'), 'account'];

export async function GET(request: NextRequest) {
  // Each check reads the pool and its liquidity: the same per-caller brake as the other chain-reading routes.
  const limited = limitRead(request, 'trade-check', 'lots');
  if (limited) return limited;
  const params = request.nextUrl.searchParams;
  for (const k of params.keys()) {
    if (!ALLOWED.includes(k)) return NextResponse.json({ error: `unknown parameter: ${k.slice(0, 30)} (allowed: ${ALLOWED.join(', ')})` }, { status: 400 });
  }
  try {
    const { status, body } = await checkAgentTrade((k) => params.get(k));
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[/api/v1/trade-check]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'check unavailable, try again shortly' }, { status: 502 });
  }
}
