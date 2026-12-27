import { NextRequest, NextResponse } from 'next/server';
import { unstable_cache } from 'next/cache';
import { getStock } from '@/lib/stocks/tokens';
import { getPriceHistory } from '@/lib/market/volatility';
import { CHART_DAYS, chartLines } from '@/lib/market/priceChart';
import { limitRead } from '@/lib/server/readGuard';

export const revalidate = 0;

// One stock's price line for a day, a week and a month (Simple's chart), from the stored onchain samples. Cached for 5
// minutes, the cadence those samples are written at, so views don't each cost a Redis request.
const getLines = unstable_cache(
  async (symbol: string) => {
    const now = Date.now();
    // An hour more than a month, so the month's change finds a sample near its start.
    const samples = await getPriceHistory(symbol, now - CHART_DAYS.month * 24 * 60 * 60_000 - 60 * 60_000);
    // A failed read comes back empty too, and an answer returned here is kept for 5 minutes: throwing keeps the last good one.
    if (samples.length === 0) throw new Error('no price history');
    return chartLines(samples, now);
  },
  ['price-chart-v1'],
  { revalidate: 300 },
);

export async function GET(request: NextRequest) {
  const limited = limitRead(request, 'price-chart');
  if (limited) return limited;
  const stock = getStock(request.nextUrl.searchParams.get('symbol') ?? '');
  if (!stock) return NextResponse.json({ error: 'unknown symbol' }, { status: 400 });
  try {
    return NextResponse.json({ symbol: stock.symbol, lines: await getLines(stock.symbol) });
  } catch {
    return NextResponse.json({ error: 'price history unavailable' }, { status: 503 });
  }
}
