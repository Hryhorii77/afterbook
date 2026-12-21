import { redis } from '../server/redis';
import { getStock } from './tokens';
import { recentReports } from './earningsDates';

// Historical earnings-day price moves — genuinely separate from
// lib/stocks/earningsDates.ts, which holds the next date and the latest one. This
// module accumulates a real history instead: each entry is one already-
// happened report, kept indefinitely (no TTL) so the sample grows quarter
// over quarter.

const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

export interface EarningsMove {
  dateStr: string;
  movePct: number;
}

function entryKey(symbol: string): string {
  return `earningsMoves:${symbol}`;
}

export async function recordEarningsMove(symbol: string, dateStr: string, movePct: number): Promise<void> {
  if (!redis) return;
  const score = Number(dateStr.replaceAll('-', ''));
  if (!Number.isFinite(score)) return;
  try {
    await redis.zadd(entryKey(symbol), { score, member: `${dateStr}:${movePct.toFixed(4)}` });
  } catch {
    // best-effort — a dropped write just means this one report is missing until re-backfilled
  }
}

/** Whether a report within a week of `dateStr` is stored: older entries came from another calendar, whose date for the same
 *  report can be a day or two off. True when Redis can't say, so a report is never stored twice. */
export async function hasEarningsMove(symbol: string, dateStr: string): Promise<boolean> {
  if (!redis) return true;
  try {
    const score = (days: number) => Number(new Date(Date.parse(`${dateStr}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10).replaceAll('-', ''));
    const existing = await redis.zrange<string[]>(entryKey(symbol), score(-7), score(7), { byScore: true });
    return existing.length > 0;
  } catch {
    return true;
  }
}

export async function getEarningsMoves(symbol: string): Promise<EarningsMove[]> {
  if (!redis) return [];
  try {
    const raw = await redis.zrange<string[]>(entryKey(symbol), 0, -1);
    return raw
      .map((entry) => {
        const idx = entry.indexOf(':');
        if (idx < 0) return null;
        const dateStr = entry.slice(0, idx);
        const movePct = Number(entry.slice(idx + 1));
        return Number.isFinite(movePct) ? { dateStr, movePct } : null;
      })
      .filter((m): m is EarningsMove => m !== null);
  } catch {
    return [];
  }
}

export interface EarningsMoveStats {
  count: number;
  meanAbsMovePct: number;
  moves: EarningsMove[];
}

export async function getEarningsMoveStats(symbol: string): Promise<EarningsMoveStats | null> {
  const moves = await getEarningsMoves(symbol);
  if (moves.length === 0) return null;
  const meanAbsMovePct = moves.reduce((sum, m) => sum + Math.abs(m.movePct), 0) / moves.length;
  return { count: moves.length, meanAbsMovePct, moves };
}

interface YahooClose {
  dateStr: string;
  close: number;
}

async function fetchYahooCloses(ticker: string, period1Sec: number, period2Sec: number): Promise<YahooClose[]> {
  for (const host of YAHOO_HOSTS) {
    try {
      const res = await fetch(`${host}/v8/finance/chart/${ticker}?interval=1d&period1=${period1Sec}&period2=${period2Sec}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AfterbookEarningsHistory/1.0)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      const timestamps: number[] | undefined = result?.timestamp;
      const closes: (number | null)[] | undefined = result?.indicators?.quote?.[0]?.close;
      if (!timestamps || !closes) continue;
      return timestamps
        .map((ts, i) => ({ dateStr: new Date(ts * 1000).toISOString().slice(0, 10), close: closes[i] }))
        .filter((c): c is YahooClose => typeof c.close === 'number');
    } catch {
      // try the next host
    }
  }
  return [];
}

/**
 * % price change from the last close *before* earningsDateStr to the
 * first close on or after earningsDateStr + 1 day — spans both the
 * before-market and after-market announcement cases (the list keeps
 * only the day, so this doesn't try to pick a single exact side), at the cost of occasionally including an extra day of
 * ordinary drift. A documented approximation, not exact attribution.
 */
export async function computeHistoricalMove(cashTicker: string, earningsDateStr: string): Promise<number | null> {
  const earningsMs = new Date(`${earningsDateStr}T12:00:00Z`).getTime();
  if (!Number.isFinite(earningsMs)) return null;

  const period1Sec = Math.floor(earningsMs / 1000) - 10 * 86_400;
  const period2Sec = Math.floor(earningsMs / 1000) + 10 * 86_400;
  const closes = await fetchYahooCloses(cashTicker, period1Sec, period2Sec);
  if (closes.length < 2) return null;

  const before = [...closes].reverse().find((c) => c.dateStr < earningsDateStr);
  const dayAfterStr = new Date(earningsMs + 86_400_000).toISOString().slice(0, 10);
  const after = closes.find((c) => c.dateStr >= dayAfterStr);
  if (!before || !after || before.close <= 0) return null;

  return ((after.close - before.close) / before.close) * 100;
}

/** Adds the % move of each recent report on our list (lib/stocks/earningsDates.ts) that isn't stored yet. Run daily by
 *  app/api/cron/earnings-sync, a few days after each report so Yahoo's closing prices have settled. Four at a time, and
 *  none started after `budgetMs`: a slow Yahoo (up to 16 s a stock) must not run the job past its 120 s. What is left is
 *  picked up by the next run. */
export async function syncEarningsMoves(reports = recentReports(), budgetMs = 60_000, clock: () => number = Date.now): Promise<number> {
  const started = clock();
  const queue = [...reports];
  let recorded = 0;
  const worker = async () => {
    while (queue.length && clock() - started < budgetMs) {
      const { symbol, date } = queue.shift()!;
      const ticker = getStock(symbol)?.cashTicker;
      if (!ticker || (await hasEarningsMove(symbol, date))) continue;
      const move = await computeHistoricalMove(ticker, date);
      if (move == null) continue;
      await recordEarningsMove(symbol, date, move);
      recorded += 1;
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (queue.length) console.warn('[earnings-sync] out of time; reports left for the next run:', queue.length);
  return recorded;
}
