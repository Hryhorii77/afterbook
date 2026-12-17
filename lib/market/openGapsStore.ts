// Every tracked stock's opens (openGaps.ts), computed once a day by the discover-tokens cron (13:00 UTC, before the
// 9:30 ET open) into one key, like /today's leaderboard (openLeaderboard.ts): reading 30 days of both series for every
// stock is two Redis reads per stock, so no request ever does it. Readers go through Next's data cache (an hour).
// Cost: per day 2 reads per stock and one write; per hour at most one read per instance.
import { unstable_cache } from 'next/cache';
import { redis } from '../server/redis';
import { STOCKS } from '../stocks/tokens';
import { getHistory, STATS_LOOKBACK_MS } from './history';
import { getPriceHistory } from './volatility';
import { openGapSummaries, openGaps, type BreakSummaries, type OpenGap } from './openGaps';

const KEY = 'opengaps:latest';
/** Three days: a missed daily run or two still leaves one. */
const TTL_S = 3 * 24 * 60 * 60;

export interface StockOpenGaps {
  opens: OpenGap[];
  summary: BreakSummaries;
}

export interface SavedOpenGaps {
  at: number;
  /** The window the opens cover, epoch ms. */
  since: number;
  stocks: Record<string, StockOpenGaps>;
  /** Every stock's opens pooled. */
  pooled: BreakSummaries;
}

export async function computeOpenGaps(now = Date.now()): Promise<SavedOpenGaps> {
  const since = now - STATS_LOOKBACK_MS;
  const stocks: Record<string, StockOpenGaps> = {};
  const pooled: OpenGap[] = [];
  // A few at a time: 2 Redis reads per stock, each ~8k members.
  for (let i = 0; i < STOCKS.length; i += 8) {
    await Promise.all(
      STOCKS.slice(i, i + 8).map(async (s) => {
        const [g, p] = await Promise.all([getHistory(s.symbol, since), getPriceHistory(s.symbol, since)]);
        const opens = openGaps(g, p, now);
        if (!opens.length) return;
        stocks[s.symbol] = { opens, summary: openGapSummaries(opens) };
        pooled.push(...opens);
      }),
    );
  }
  return { at: now, since, stocks, pooled: openGapSummaries(pooled) };
}

/** Cron only: computes and saves (unless `save` is false). Returns how many stocks. An empty result (history
 *  unreadable) never replaces a good saved one. */
export async function refreshOpenGaps({ save = true, now = Date.now() }: { save?: boolean; now?: number } = {}): Promise<number> {
  const r = await computeOpenGaps(now);
  const n = Object.keys(r.stocks).length;
  if (save && redis && n > 0) await redis.set(KEY, r, { ex: TTL_S });
  return n;
}

function isSaved(v: unknown): v is SavedOpenGaps {
  if (!v || typeof v !== 'object') return false;
  const { at, since, stocks, pooled } = v as Partial<SavedOpenGaps>;
  return typeof at === 'number' && typeof since === 'number' && !!stocks && typeof stocks === 'object' && !!pooled && typeof pooled === 'object';
}

async function readOpenGaps(): Promise<SavedOpenGaps | null> {
  if (!redis) return null;
  const v = await redis.get<unknown>(KEY).catch(() => null);
  return isSaved(v) ? v : null;
}

/** The saved opens through the data cache (an hour), or null when there are none yet. */
export const getOpenGaps = unstable_cache(readOpenGaps, ['opengaps-v1'], { revalidate: 3600 });

