// The gap alerts' one Redis key (gapAlerts.ts). Written only by the 5-minute alerts cron, under its lock, and only while the
// US market is fully shut (about half the week): one read and one write a run then, about 9,000 requests a month. Read
// straight from Redis, one request per call: a cached copy could be hours old on a quiet route, and "nothing new" would be
// wrong. Only a paid call reaches it.
import { redis } from '../server/redis';
import { sessionStateAt } from './marketClock';
import { nextGapAlerts, type SavedGapAlerts } from './gapAlerts';
import type { TapeResult } from './tape';

const KEY = 'gapalerts:v1';
/** Longer than the 7 days an alert is kept. */
const TTL_S = 10 * 24 * 60 * 60;

export function isSavedGapAlerts(v: unknown): v is SavedGapAlerts {
  if (!v || typeof v !== 'object') return false;
  const { at, open, state, events } = v as Partial<SavedGapAlerts>;
  return typeof at === 'number' && typeof open === 'string' && !!state && typeof state === 'object' && Array.isArray(events);
}

/** Cron only. Returns how many new alerts were saved, or null when there was nothing to do (the market isn't fully shut, a
 *  carried-over tape, no Redis). Throws when Redis fails, so a failed read never overwrites the saved alerts. */
export async function recordGapAlerts(tape: Pick<TapeResult, 'rows' | 'error'>, now = Date.now()): Promise<number | null> {
  if (!redis || tape.error || !sessionStateAt(new Date(now)).startsWith('closed')) return null;
  const v = await redis.get<unknown>(KEY);
  const next = nextGapAlerts(isSavedGapAlerts(v) ? v : null, tape.rows, now);
  await redis.set(KEY, next, { ex: TTL_S });
  return next.events.filter((e) => e.ts === now).length;
}

/** The saved alerts, or null (not saved yet, or Redis failed). */
export async function getGapAlerts(): Promise<SavedGapAlerts | null> {
  if (!redis) return null;
  const v = await redis.get<unknown>(KEY).catch(() => null);
  return isSavedGapAlerts(v) ? v : null;
}
