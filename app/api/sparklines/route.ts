import { NextResponse } from 'next/server';
import { unstable_cache } from 'next/cache';
import { STOCKS } from '@/lib/stocks/tokens';
import { getPriceHistory, type PriceSample } from '@/lib/market/volatility';
import { bucket, changeSince } from '@/lib/market/priceChart';

export const revalidate = 0;

const WINDOW_DAYS = 30;
const POINTS = 48;
const DAY_MS = 24 * 60 * 60_000;

// One request for every row: a time-bucketed price series over the stored
// window (up to 30 days) and the 24h change, both from the on-chain price
// samples already collected for the volatility maths. Cached for 5 minutes, the cadence those
// samples are written at (the alerts cron), so nothing newer is missed; at about 40 stocks a 2-minute
// cache cost ~800k Redis reads a month.
const getAll = unstable_cache(
  async () => {
    const now = Date.now();
    const raw: Record<string, PriceSample[]> = {};
    const change24h: Record<string, number | null> = {};
    const spanDays: Record<string, number> = {};
    let oldest = now;
    await Promise.all(
      STOCKS.map(async (s) => {
        const samples = await getPriceHistory(s.symbol, now - WINDOW_DAYS * DAY_MS);
        raw[s.symbol] = samples;
        if (samples.length) {
          oldest = Math.min(oldest, samples[0].ts);
          spanDays[s.symbol] = Number(((now - samples[0].ts) / DAY_MS).toFixed(1));
        } else {
          spanDays[s.symbol] = 0;
        }
        change24h[s.symbol] = changeSince(samples, now, DAY_MS);
      }),
    );
    // The shared axis starts at the oldest stored sample (capped at 30 days) and the
    // header's "Past Nd" is its length, so it never claims more than exists.
    const series: Record<string, (number | null)[]> = {};
    for (const s of STOCKS) series[s.symbol] = bucket(raw[s.symbol], oldest, now, POINTS);
    const days = Math.max(1, Math.min(WINDOW_DAYS, Math.round((now - oldest) / DAY_MS)));
    return { series, change24h, days, spanDays };
  },
  ['trend-30d-v2'],
  { revalidate: 300 },
);

export async function GET() {
  return NextResponse.json(await getAll());
}
