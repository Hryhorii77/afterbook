import { NextRequest, NextResponse } from 'next/server';
import { withX402 } from '@x402/next';
import { getStock } from '@/lib/stocks/tokens';
import { getHistory } from '@/lib/market/history';
import { getCachedPoolState } from '@/lib/market/quote';
import { noMarketReason } from '@/lib/market/noMarket';
import { getCachedLiquidityDistribution } from '@/lib/market/depth';
import { x402Configured, getX402Server, X402_PAYOUT_ADDRESS, X402_NETWORK, X402_PRICE_PREMIUM } from '@/lib/server/x402';
import { bazaarListing, x402Route } from '@/lib/server/x402Discovery';
import { withPrecheck } from '@/lib/server/x402Precheck';
import { sessionStateAt } from '@/lib/market/marketClock';
import { TAPE_MAIN_DEPTH_USD } from '@/lib/market/liquidity';
import { unknownParam, HISTORY_SESSIONS, keepsSession, sessionSummary, type HistorySession } from '@/lib/server/x402Routes';
import { limitRead } from '@/lib/server/readGuard';

export const revalidate = 0;

const MAX_LOOKBACK_MS = 30 * 24 * 60 * 60_000;

async function handler(request: NextRequest) {
  // Per caller, in memory (2026-12-02): the handler runs after the payment is verified and before it settles, so one
  // signed payment sent many times at once could run many chain reads (review of #254). A 429 isn't charged.
  const limited = limitRead(request, 'agent-history', 'lots');
  if (limited) return limited;
  const { searchParams } = new URL(request.url);
  const bad = unknownParam('history', searchParams);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  const symbol = searchParams.get('symbol') ?? '';

  const stock = getStock(symbol);
  if (!stock) {
    return NextResponse.json({ error: 'unknown symbol' }, { status: 400 });
  }

  const sessionParam = searchParams.get('session') || 'all';
  if (!(HISTORY_SESSIONS as readonly string[]).includes(sessionParam)) {
    return NextResponse.json({ error: `session must be one of: ${HISTORY_SESSIONS.join(', ')}` }, { status: 400 });
  }
  const session = sessionParam as HistorySession;
  const sinceParam = searchParams.get('since');
  const requestedSince = sinceParam && Number.isFinite(Number(sinceParam)) ? Number(sinceParam) : Date.now() - MAX_LOOKBACK_MS;
  // lib/market/history.ts only retains 30 days server-side anyway — clamp here too
  // so the response's `since` field never claims a wider window than the
  // data actually covers.
  const sinceMs = Math.max(requestedSince, Date.now() - MAX_LOOKBACK_MS);

  try {
    const [samples, state] = await Promise.all([getHistory(stock.symbol, sinceMs), getCachedPoolState(stock)]);
    const distribution = await getCachedLiquidityDistribution(stock, state);
    const noPriceReason = await noMarketReason(stock, state);
    const basisHistory = samples
      // Without a real market now, an old sample that didn't record its depth proves nothing.
      .filter((s) => !noPriceReason || s.depthUsd != null)
      .map((s) => ({
        ...s,
        session: sessionStateAt(new Date(s.ts)),
        thinPool: s.depthUsd == null ? null : s.depthUsd < TAPE_MAIN_DEPTH_USD,
      }))
      .filter((s) => keepsSession(session, s.session));
    return NextResponse.json({
      symbol: stock.symbol,
      since: sinceMs,
      // Each sample says what the US market was doing then (2026-12-02, agents' feedback): gaps of several hundred bp
      // while it is shut are the token moving before the stock can, measured against the last after-hours,
      // pre-market or closing price; not bad data. Samples whose real-stock price was stale are never recorded.
      // thinPool (2026-12-02): the pool held under $250k when the sample was taken, so its price may be stale; null for
      // samples from before depth was recorded.
      // session=open keeps only regular-hours samples, the ones measured against a live price (2026-12-03).
      sessionFilter: session,
      // Gap sizes per session group, over the samples below (owner, 2026-12-03).
      sessionSummary: sessionSummary(basisHistory),
      basisHistory,
      tickDistribution: noPriceReason ? { ...distribution, currentPriceUsd: null } : distribution,
      noPriceReason,
    });
  } catch (err) {
    // The cause goes to the server log, not the response (it can name RPC hosts, contract errors).
    console.error('[/api/v1/x402/history]', err);
    return NextResponse.json({ error: 'history unavailable' }, { status: 502 });
  }
}

// Backtesting-oriented tier: the same 30-day basis samples the free basis
// chart draws from (lib/market/history.ts), plus the live tick-liquidity
// distribution lib/market/depth.ts computes for the depth chart — bundled since a
// backtest wants both the historical mispricing signal and how thick the
// book was to trade against it.
export const GET: (request: NextRequest) => Promise<NextResponse> = x402Configured
  ? withPrecheck('history', withX402<unknown>(
      handler,
      x402Route('history', {
        ...bazaarListing('history'),
        accepts: {
          scheme: 'exact',
          price: X402_PRICE_PREMIUM,
          network: X402_NETWORK,
          payTo: X402_PAYOUT_ADDRESS!,
        },
        description: '30-day basis-history samples plus the current on-chain tick liquidity distribution for one of Afterbook\'s tracked stock pools.',
      }),
      getX402Server(),
    ))
  : async () => NextResponse.json({ error: 'x402 tier not configured' }, { status: 503 });
