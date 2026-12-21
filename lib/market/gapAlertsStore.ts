// The gap alerts' one Redis key (gapAlerts.ts). Written only by the 5-minute alerts cron, under its lock: while the US market
// is fully shut (about half the week), and in the last 20 minutes of after-hours to catch the real stocks' last prices. One
// read and at most one write a run then, about 9,000 requests a month. Read straight from Redis, one request per call: a
// cached copy could be hours old on a quiet route, and "nothing new" would be wrong. Only a paid call reaches it.
import { redis } from '../server/redis';
import { getNextOpen, sessionStateAt } from './marketClock';
import { catchRefs, nextGapAlerts, shutSince, type SavedGapAlerts } from './gapAlerts';
import { isThinPool } from './liquidity';
import { fetchCashPrice, type TapeResult } from './tape';

const KEY = 'gapalerts:v1';
/** Longer than the 7 days an alert is kept. */
const TTL_S = 10 * 24 * 60 * 60;
/** Several runs, so one failed read of the prices doesn't leave the whole night unchecked. */
const CATCH_MS = 20 * 60_000;

export function isSavedGapAlerts(v: unknown): v is SavedGapAlerts {
  if (!v || typeof v !== 'object') return false;
  const { at, open, state, seen, refs, missed, events } = v as Partial<SavedGapAlerts>;
  return typeof at === 'number' && typeof open === 'string' && !!state && typeof state === 'object' && !!seen && typeof seen === 'object' && !!refs && typeof refs.open === 'string' && !!refs.prices && !!missed && typeof missed === 'object' && !Array.isArray(missed) && Array.isArray(events);
}

/** The night's first run asks Yahoo again for each deep stock's last after-hours trade: the runs before the market shut can
 *  miss its last minutes, or fail altogether, which would leave a whole weekend unchecked. Runs in the next 4 hours ask
 *  only for the stocks still without a price (Yahoo's minute bars are read back 4 hours, lib/market/tape.ts). */
async function catchLate(prev: SavedGapAlerts | null, rows: TapeResult['rows'], now: number): Promise<SavedGapAlerts | null> {
  const shutAt = shutSince(now);
  if (shutAt == null) return prev;
  const open = getNextOpen(new Date(now)).toISOString();
  const first = prev?.open !== open;
  const due = rows.filter((r) => r.depthUsd != null && !isThinPool(r) && (first || prev?.refs.open !== open || !prev.refs.prices[r.symbol]));
  if (!due.length) return prev;
  const late = await Promise.all(
    due.map(async (r) => {
      const c = await fetchCashPrice(r.cashTicker, true).catch(() => null);
      return { ...r, cashLastUsd: c?.postMarketPrice ?? null, cashAsOfMs: c?.postMarketAsOfMs ?? null, cashPriceType: 'after-hours' as const, cashStale: false };
    }),
  );
  return catchRefs(prev, late, shutAt);
}

/** Cron only. Returns how many new alerts were saved, 'prices' when it caught the stocks' last prices, or null when nothing
 *  was saved (not the hours for it, a carried-over tape, too few readings, no Redis). Throws when Redis fails, so a failed
 *  read never overwrites the saved alerts. */
export async function recordGapAlerts(tape: Pick<TapeResult, 'rows' | 'error'>, now = Date.now()): Promise<number | 'prices' | null> {
  if (!redis || tape.error) return null;
  const state = sessionStateAt(new Date(now));
  const shut = state.startsWith('closed');
  if (!shut && !(state === 'after-hours' && sessionStateAt(new Date(now + CATCH_MS)).startsWith('closed'))) return null;
  const v = await redis.get<unknown>(KEY);
  const prev = isSavedGapAlerts(v) ? v : null;
  const next = shut ? nextGapAlerts(await catchLate(prev, tape.rows, now), tape.rows, now) : catchRefs(prev, tape.rows, now);
  if (!next) {
    console.error('[gap alerts] no prices caught before the break, or under half of those stocks readable; nothing saved');
    return null;
  }
  await redis.set(KEY, next, { ex: TTL_S });
  return shut ? next.events.filter((e) => e.ts === now).length : 'prices';
}

/** The saved alerts, or null (not saved yet, or Redis failed). */
export async function getGapAlerts(): Promise<SavedGapAlerts | null> {
  if (!redis) return null;
  const v = await redis.get<unknown>(KEY).catch(() => null);
  return isSavedGapAlerts(v) ? v : null;
}
