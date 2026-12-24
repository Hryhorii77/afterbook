import { NextRequest, NextResponse } from 'next/server';
import { withX402 } from '@x402/next';
import { getStock } from '@/lib/stocks/tokens';
import { getCachedPoolState, midPriceUsd, tickForPriceUsd } from '@/lib/market/quote';
import { noMarketReason } from '@/lib/market/noMarket';
import { getPriceHistory, computeInRangeBounds } from '@/lib/market/volatility';
import { nextEarnings } from '@/lib/stocks/earningsDates';
import { computeDivergenceLossAtBoundary } from '@/lib/lp/lpRange';
import { rangeEarnings } from '@/lib/lp/rangeEarnings';
import { x402Configured, getX402Server, X402_PAYOUT_ADDRESS, X402_NETWORK, X402_PRICE_PREMIUM } from '@/lib/server/x402';
import { bazaarListing, x402Route } from '@/lib/server/x402Discovery';
import { withPrecheck } from '@/lib/server/x402Precheck';
import { unknownParam } from '@/lib/server/x402Routes';
import { limitRead } from '@/lib/server/readGuard';

export const revalidate = 0;

const DEFAULT_HOLDING_DAYS = 7;
const DEFAULT_TARGET_PROBABILITY_PCT = 70;
const PRICE_HISTORY_LOOKBACK_MS = 30 * 24 * 60 * 60_000;

// No options-implied-vol source exists anywhere in this app (see
// lib/stocks/earningsDates.ts and Bankr's separate "earnings volatility
// premium" suggestion for that gap) — this is a documented heuristic
// widening, not a real implied-move estimate, applied only when the
// earnings date actually falls inside the requested holding window.
const EARNINGS_VOL_WIDENING_FACTOR = 1.5;

async function handler(request: NextRequest) {
  // Per caller, in memory (2026-12-02): the handler runs after the payment is verified and before it settles, so one
  // signed payment sent many times at once could run many chain reads (review of #254). A 429 isn't charged.
  const limited = limitRead(request, 'agent-lp-range', 'lots');
  if (limited) return limited;
  const { searchParams } = new URL(request.url);
  const bad = unknownParam('lp-range', searchParams);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  const symbol = searchParams.get('symbol') ?? '';

  const stock = getStock(symbol);
  if (!stock) {
    return NextResponse.json({ error: 'unknown symbol' }, { status: 400 });
  }

  const holdingDaysRaw = searchParams.get('holdingDays');
  const holdingDays = holdingDaysRaw && Number.isFinite(Number(holdingDaysRaw)) ? Number(holdingDaysRaw) : DEFAULT_HOLDING_DAYS;
  if (holdingDays <= 0 || holdingDays > 365) {
    return NextResponse.json({ error: 'holdingDays must be between 1 and 365' }, { status: 400 });
  }

  const targetProbRaw = searchParams.get('targetProbabilityPct');
  const targetProbabilityPct = targetProbRaw && Number.isFinite(Number(targetProbRaw)) ? Number(targetProbRaw) : DEFAULT_TARGET_PROBABILITY_PCT;
  if (targetProbabilityPct <= 0 || targetProbabilityPct >= 100) {
    return NextResponse.json({ error: 'targetProbabilityPct must be between 0 and 100' }, { status: 400 });
  }

  try {
    const earnings = rangeEarnings(stock.cashTicker, nextEarnings(stock.symbol), holdingDays, Date.now(), stock.fund);
    const [state, priceHistory] = await Promise.all([
      getCachedPoolState(stock),
      getPriceHistory(stock.symbol, Date.now() - PRICE_HISTORY_LOOKBACK_MS),
    ]);

    // No range around a price that means nothing. Not charged.
    const noPriceReason = await noMarketReason(stock, state);
    if (noPriceReason) return NextResponse.json({ error: noPriceReason, noPriceReason }, { status: 422 });

    const currentPriceUsd = midPriceUsd(state, stock);

    const bounds = computeInRangeBounds(priceHistory, currentPriceUsd, holdingDays, targetProbabilityPct);
    if (!bounds) {
      return NextResponse.json({ error: 'not enough price history yet for this symbol' }, { status: 503 });
    }

    // Widen symmetrically in log-price space around the current price,
    // same shape computeInRangeBounds already produces — a flat multiplier
    // on distance-from-current, not a re-run of the sigma model.
    const widen = earnings.earningsAdjustmentApplied ? EARNINGS_VOL_WIDENING_FACTOR : 1;
    const lowUsd = currentPriceUsd * (bounds.lowUsd / currentPriceUsd) ** widen;
    const highUsd = currentPriceUsd * (bounds.highUsd / currentPriceUsd) ** widen;

    const tickLower = tickForPriceUsd(highUsd, state.multiplier, stock);
    const tickUpper = tickForPriceUsd(lowUsd, state.multiplier, stock);
    const divergenceLoss = computeDivergenceLossAtBoundary(lowUsd, highUsd, currentPriceUsd);

    return NextResponse.json({
      symbol: stock.symbol,
      currentPriceUsd,
      holdingDays,
      targetProbabilityPct,
      annualizedVol: bounds.sigma,
      ...earnings,
      recommendedRange: {
        lowUsd,
        highUsd,
        tickLower,
        tickUpper,
      },
      // Impermanent-loss benchmark if price reaches exactly the low/high
      // edge of the recommended range — see lib/lp/lpRange.ts for the
      // derivation. Not fees (which offset it separately).
      divergenceLossAtBoundary: divergenceLoss,
    });
  } catch (err) {
    // The cause goes to the server log, not the response (it can name RPC hosts, contract errors).
    console.error('[/api/v1/x402/lp-range]', err);
    return NextResponse.json({ error: 'lp-range unavailable' }, { status: 502 });
  }
}

// Agent-facing sizing tool: pass a ticker and a target holding period, get
// back a tick range sized from realized volatility (widened if earnings
// fall inside the window) instead of the agent having to pull 30 days of
// price history and reimplement lib/market/volatility.ts's estimator itself.
export const GET: (request: NextRequest) => Promise<NextResponse> = x402Configured
  ? withPrecheck('lp-range', withX402<unknown>(
      handler,
      x402Route('lp-range', {
        ...bazaarListing('lp-range'),
        accepts: {
          scheme: 'exact',
          price: X402_PRICE_PREMIUM,
          network: X402_NETWORK,
          payTo: X402_PAYOUT_ADDRESS!,
        },
        description: 'Recommended concentrated-liquidity tick range for one of Afterbook\'s tracked stock pools, sized from realized volatility and a target holding period, plus the divergence-loss benchmark at each edge of that range. Widened when an announced earnings date falls inside the period; says so when no date is known.',
      }),
      getX402Server(),
    ))
  : async () => NextResponse.json({ error: 'x402 tier not configured' }, { status: 503 });
