// What the pool said while the US market was shut, and what the stock did at the open (2026-12-18; lib/market/openGaps.ts).
// Read-only data: the opens come from one key the daily cron writes (lib/market/openGapsStore.ts, read through the data
// cache), the live part from the cached tape. Never a signal to any trade path, never a forecast.
import { NextRequest, NextResponse } from 'next/server';
import { withX402 } from '@x402/next';
import { getStock } from '@/lib/stocks/tokens';
import { getTape } from '@/lib/market/tape';
import { getSessionInfo } from '@/lib/market/marketClock';
import { getOpenGaps } from '@/lib/market/openGapsStore';
import { OPEN_GAPS_NOTE } from '@/lib/market/openGaps';
import { x402Configured, getX402Server, X402_PAYOUT_ADDRESS, X402_NETWORK, X402_PRICE_PREMIUM } from '@/lib/server/x402';
import { bazaarListing, x402Route } from '@/lib/server/x402Discovery';
import { withPrecheck } from '@/lib/server/x402Precheck';
import { unknownParam } from '@/lib/server/x402Routes';
import { limitRead } from '@/lib/server/readGuard';

export const revalidate = 0;

/** How long the live part may wait for the tape (cached in-process for 20 s; a cold build reads every pool). */
const TAPE_WAIT_MS = 3000;

/** The tape's rows, or null after TAPE_WAIT_MS (the timer is cleared either way). */
export async function liveRows(waitMs = TAPE_WAIT_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), waitMs)));
  const tape = await Promise.race([getTape().catch(() => null), late]).finally(() => clearTimeout(timer));
  return tape?.rows ?? null;
}

/** Paid answers are per call: never held by a shared cache. */
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

async function handler(request: NextRequest) {
  const limited = limitRead(request, 'agent-open-gaps', 'lots');
  if (limited) return limited;
  const { searchParams } = new URL(request.url);
  const bad = unknownParam('open-gaps', searchParams);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  const symbolParam = searchParams.get('symbol');
  const stock = symbolParam ? getStock(symbolParam) : null;
  if (symbolParam && !stock) return NextResponse.json({ error: 'unknown symbol' }, { status: 400 });

  const [saved, rows] = await Promise.all([getOpenGaps().catch(() => null), liveRows()]);
  // A 5xx is never charged: without the day's data there is nothing to sell.
  if (!saved) return NextResponse.json({ error: 'open gaps not computed yet; try again later' }, { status: 503 });
  const session = getSessionInfo();
  const live = (symbol: string) => {
    const r = rows?.find((x) => x.symbol === symbol);
    if (!r || r.basisBp == null) return null;
    return { gapBp: Math.round(r.basisBp * 10) / 10, against: r.cashPriceType, stale: r.cashStale, thinPool: r.thinPool ?? null };
  };
  const base = { since: saved.since, computedAt: saved.at, session: { state: session.state, nextOpen: session.nextOpenIso }, note: OPEN_GAPS_NOTE };

  if (stock) {
    const s = saved.stocks[stock.symbol];
    return NextResponse.json({ ...base, symbol: stock.symbol, now: live(stock.symbol), summary: s?.summary ?? null, opens: s?.opens ?? [] }, NO_STORE);
  }
  return NextResponse.json({
    ...base,
    pooled: saved.pooled,
    stocks: Object.entries(saved.stocks).map(([symbol, s]) => ({ symbol, now: live(symbol), summary: s.summary })),
  }, NO_STORE);
}

export const GET: (request: NextRequest) => Promise<NextResponse> = x402Configured
  ? withPrecheck('open-gaps', withX402<unknown>(
      handler,
      x402Route('open-gaps', {
        ...bazaarListing('open-gaps'),
        accepts: { scheme: 'exact', price: X402_PRICE_PREMIUM, network: X402_NETWORK, payTo: X402_PAYOUT_ADDRESS! },
        description: 'What each tracked stock’s Base pool priced while the US market was shut, and how far the real stock moved at the open: every open over 30 days, by night, weekend or holiday, plus the live gap now.',
      }),
      getX402Server(),
    ))
  : async () => NextResponse.json({ error: 'x402 tier not configured' }, { status: 503 });
