// Every tracked stock's opens (openGaps.ts), computed once a day by the discover-tokens cron (13:00 UTC, before the
// 9:30 ET open) into one key, like /today's leaderboard (openLeaderboard.ts): reading 30 days of both series for every
// stock is two Redis reads per stock, so no request ever does it. Readers go through Next's data cache (an hour).
// Cost: per day 2 reads per stock and one write; per hour at most one read per instance.
import { unstable_cache } from 'next/cache';
import { redis } from '../server/redis';
import { STOCKS } from '../stocks/tokens';
import { getHistory, STATS_LOOKBACK_MS } from './history';
import { getPriceHistory } from './volatility';
import { getTape } from './tape';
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

export function isSaved(v: unknown): v is SavedOpenGaps {
  if (!v || typeof v !== 'object') return false;
  const { at, since, stocks, pooled } = v as Partial<SavedOpenGaps>;
  return typeof at === 'number' && typeof since === 'number' && !!stocks && typeof stocks === 'object' && !Array.isArray(stocks) && !!pooled && typeof pooled === 'object' && !Array.isArray(pooled);
}

async function readOpenGaps(): Promise<SavedOpenGaps | null> {
  if (!redis) return null;
  const v = await redis.get<unknown>(KEY).catch(() => null);
  return isSaved(v) ? v : null;
}

/** Throws when there is nothing to cache, so the data cache never holds a miss: Next doesn't cache a thrown error
 *  (review of #305: a call before the first cron run, or one Redis blip, would otherwise answer 503 for an hour). */
const cachedOpenGaps = unstable_cache(
  async () => {
    const v = await readOpenGaps();
    if (!v) throw new Error('open gaps not saved yet');
    return v;
  },
  ['opengaps-v1'],
  { revalidate: 3600 },
);

/** The saved opens through the data cache (an hour), or null when there are none yet (a miss is never cached). */
export async function getOpenGaps(): Promise<SavedOpenGaps | null> {
  return cachedOpenGaps().catch(() => null);
}

// The route's live part (the gap now), kept here rather than in the route file: Next only expects handlers there.
/** How long the live part may wait for the tape (cached in-process for 20 s; a cold build reads every pool). */
const TAPE_WAIT_MS = 3000;

/** The tape's rows, or null after TAPE_WAIT_MS (the timer is cleared either way) or when the build failed and the tape
 *  carried old rows over, onchain prices included: they aren't the gap now, however old they are. */
export async function liveRows(waitMs = TAPE_WAIT_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), waitMs)));
  const tape = await Promise.race([getTape().catch(() => null), late]).finally(() => clearTimeout(timer));
  return tape && !tape.error ? tape.rows : null;
}
