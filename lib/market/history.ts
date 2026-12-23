import { redis } from '../server/redis';
import { NO_MARKET_DEPTH_USD } from './liquidity';
import { getSessionInfo, nyDateKey, nyOpenInstant, isTradingDay } from './marketClock';

// Basis-since-close history, sampled every 5 minutes by the alerts cron (recordTapeSamples in
// lib/market/tape.ts, called from /api/cron/alerts) off the tape it already reads, so no extra RPC calls.
// Until 2026-10-18 every warm serverless instance sampled off real traffic on its own, which
// multiplied the Redis writes by the number of instances and, with the rest, hit the Upstash
// plan's monthly request cap.

// Just under the cron's 5 minutes, so a tick that fires a little early still samples.
const SAMPLE_INTERVAL_MS = 4 * 60_000;
// 30 days — long enough for a meaningful closed-period stat (see
// getClosedPeriodStats below), not just "Friday close -> Monday reopen"
// like the original sparkline needed. Storage impact is trivial: all ten
// symbols at this 5-min throttle is a few tens of thousands of small
// sorted-set entries at most.
const RETENTION_MS = 30 * 24 * 60 * 60_000;

// Module-level: survives across requests on a warm lambda, same pattern as
// lib/market/tape.ts's cache. Only gates how often we bother writing — losing it on
// a cold start just means the next request writes one redundant sample.
const lastSampleMs = new Map<string, number>();

// Trimming old samples is its own command, so it runs on the first sample of each hour, not on every
// sample (Redis usage, 2026-10-18).
const trimDue = (now: number) => new Date(now).getUTCMinutes() < 5;

export interface HistorySample {
  ts: number;
  basisBp: number;
  /** The pool's depth when the sample was taken, whole dollars. Recorded since 2026-12-02 (agents' feedback: wide gaps
   *  during market hours come from thin pools, and nothing said which); missing on older samples. */
  depthUsd?: number;
}

export async function recordSample(symbol: string, basisBp: number | null, now: number, depthUsd: number | null = null): Promise<void> {
  if (!redis || basisBp == null) return;

  const last = lastSampleMs.get(symbol) ?? 0;
  if (now - last < SAMPLE_INTERVAL_MS) return;
  lastSampleMs.set(symbol, now);

  const key = `hist:${symbol}`;
  try {
    await Promise.all([
      // `ts:basisBp`, plus `:depthUsd` when the depth was read (the same one request as before).
      redis.zadd(key, { score: now, member: `${now}:${basisBp.toFixed(2)}${depthUsd != null && Number.isFinite(depthUsd) ? `:${Math.round(depthUsd)}` : ''}` }),
      trimDue(now) ? redis.zremrangebyscore(key, 0, now - RETENTION_MS) : null,
    ]);
  } catch {
    // best-effort — a dropped sample just leaves a gap in the sparkline
  }
}

export async function getHistory(symbol: string, sinceMs: number): Promise<HistorySample[]> {
  if (!redis) return [];
  try {
    const raw = await redis.zrange<string[]>(`hist:${symbol}`, sinceMs, Date.now(), {
      byScore: true,
    });
    return raw
      .map((entry) => {
        const parts = entry.split(':');
        if (parts.length < 2 || parts.length > 3) return null;
        const ts = Number(parts[0]);
        const basisBp = Number(parts[1]);
        if (!Number.isFinite(ts) || !Number.isFinite(basisBp)) return null;
        const depthUsd = parts.length === 3 ? Number(parts[2]) : NaN;
        // Recorded before empty pools stopped being recorded (2026-12-23): not a price anyone could trade at.
        if (depthUsd < NO_MARKET_DEPTH_USD) return null;
        return Number.isFinite(depthUsd) ? { ts, basisBp, depthUsd } : { ts, basisBp };
      })
      .filter((s): s is HistorySample => s !== null);
  } catch {
    return [];
  }
}

export interface ClosedPeriodStats {
  count: number;
  meanBp: number;
  meanAbsBp: number;
  maxAbsBp: number;
}

const MIN_SAMPLES_FOR_STATS = 20;

// Shared "how far back" window for both stats below — exported so callers
// beyond app/api/history/stats (e.g. app/(light)/today's leaderboard) don't have to
// re-guess the same 30-day figure as a separate literal.
export const STATS_LOOKBACK_MS = 30 * 24 * 60 * 60_000;

/**
 * Summarizes how big the basis typically gets while the cash market is
 * NOT open — the product's actual premise (24/7 onchain vs 24/5 cash),
 * not a precise "N hours since close" curve (that would need deriving
 * exact close boundaries per day, which lib/market/marketClock.ts doesn't
 * expose). getSessionInfo is a pure NYSE-calendar function, so calling
 * it with a past sample's own timestamp correctly classifies what the
 * session state was at that moment, not the current one.
 */
export async function getClosedPeriodStats(symbol: string, sinceMs: number): Promise<ClosedPeriodStats | null> {
  const samples = await getHistory(symbol, sinceMs);
  const closed = samples.filter((s) => getSessionInfo(new Date(s.ts)).state !== 'open');
  if (closed.length < MIN_SAMPLES_FOR_STATS) return null;

  const sum = closed.reduce((acc, s) => acc + s.basisBp, 0);
  const sumAbs = closed.reduce((acc, s) => acc + Math.abs(s.basisBp), 0);
  const maxAbs = closed.reduce((acc, s) => Math.max(acc, Math.abs(s.basisBp)), 0);

  return {
    count: closed.length,
    meanBp: sum / closed.length,
    meanAbsBp: sumAbs / closed.length,
    maxAbsBp: maxAbs,
  };
}

export interface OpenSnapStats {
  days30: number;
  /** Sessions (of days30) where |basis| was smaller 30 min after the open than just before it. */
  reverted30: number;
  revertedPct30: number;
  days90: number;
  reverted90: number;
  revertedPct90: number;
}

// How far before 9:30 ET a sample can be and still count as "the pre-open
// basis" — wide because pre-open sampling depends on someone loading the
// page overnight/pre-market, which is sparser traffic than during the day.
const PRE_OPEN_LOOKBACK_MS = 3 * 60 * 60_000;
// How close a sample needs to land to the 30/90-min-after-open mark to
// count for that bucket — tight enough that "shortly after open" means
// what it says, loose enough to survive the opportunistic 5-min sampling.
const POST_OPEN_TOLERANCE_MS = 15 * 60_000;
export const MIN_DAYS_FOR_OPEN_SNAP = 8;

function closestBefore(samples: HistorySample[], targetMs: number, maxAgeMs: number): HistorySample | null {
  let best: HistorySample | null = null;
  for (const s of samples) {
    if (s.ts > targetMs || targetMs - s.ts > maxAgeMs) continue;
    if (!best || s.ts > best.ts) best = s;
  }
  return best;
}

function closestNear(samples: HistorySample[], targetMs: number, toleranceMs: number): HistorySample | null {
  let best: HistorySample | null = null;
  let bestDiff = Infinity;
  for (const s of samples) {
    const diff = Math.abs(s.ts - targetMs);
    if (diff > toleranceMs) continue;
    if (diff < bestDiff) {
      best = s;
      bestDiff = diff;
    }
  }
  return best;
}

/**
 * "At 9:30 ET, basis usually did X" — for each trading day in the window,
 * compares the last sample before that day's 9:30am NY open (the closed-
 * market basis) against samples ~30min and ~90min after, and reports how
 * often |basis| shrank (reverted toward zero) rather than widened or held.
 * Reuses the same opportunistically-sampled history as the sparkline — no
 * new sampling, just a different slice of the same 30-day window.
 */
export async function getOpenSnapStats(symbol: string, sinceMs: number): Promise<OpenSnapStats | null> {
  const samples = await getHistory(symbol, sinceMs);
  if (samples.length === 0) return null;

  const dateKeys = new Set<string>();
  for (const s of samples) {
    const key = nyDateKey(new Date(s.ts));
    const weekday = new Date(`${key}T12:00:00.000Z`).getUTCDay();
    if (isTradingDay(key, weekday)) dateKeys.add(key);
  }

  let days30 = 0;
  let reverted30 = 0;
  let days90 = 0;
  let reverted90 = 0;

  for (const dateKey of dateKeys) {
    const openMs = nyOpenInstant(dateKey).getTime();
    const preOpen = closestBefore(samples, openMs, PRE_OPEN_LOOKBACK_MS);
    if (!preOpen) continue;

    const post30 = closestNear(samples, openMs + 30 * 60_000, POST_OPEN_TOLERANCE_MS);
    if (post30) {
      days30++;
      if (Math.abs(post30.basisBp) < Math.abs(preOpen.basisBp)) reverted30++;
    }

    const post90 = closestNear(samples, openMs + 90 * 60_000, POST_OPEN_TOLERANCE_MS);
    if (post90) {
      days90++;
      if (Math.abs(post90.basisBp) < Math.abs(preOpen.basisBp)) reverted90++;
    }
  }

  if (days30 < MIN_DAYS_FOR_OPEN_SNAP && days90 < MIN_DAYS_FOR_OPEN_SNAP) return null;

  return {
    days30,
    reverted30,
    revertedPct30: days30 > 0 ? (reverted30 / days30) * 100 : 0,
    days90,
    reverted90,
    revertedPct90: days90 > 0 ? (reverted90 / days90) * 100 : 0,
  };
}
