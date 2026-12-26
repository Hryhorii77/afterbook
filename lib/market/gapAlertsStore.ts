// The gap alerts' one Redis key (gapAlerts.ts). Written only by the 5-minute alerts cron, under its lock: while the US market
// is fully shut (about half the week), and in the last 20 minutes of after-hours to note the tokens' multipliers. One
// read and at most one write a run then, about 9,000 requests a month. Read straight from Redis, one request per call: a
// cached copy could be hours old on a quiet route, and "nothing new" would be wrong. Only a paid call reaches it (a plan link's page reads only the last prices, cached: getShutPrices).
import { unstable_cache } from 'next/cache';
import { redis } from '../server/redis';
import { getNextOpen, sessionStateAt } from './marketClock';
import { catchRefs, nextGapAlerts, noteMultipliers, shutSince, type SavedGapAlerts } from './gapAlerts';
import { isThinPool } from './liquidity';
import { fetchCashPrice, type TapeResult } from './tape';

const KEY = 'gapalerts:v1';
/** Longer than the 7 days an alert is kept. */
const TTL_S = 10 * 24 * 60 * 60;
/** Several runs, so one failed read of the multipliers doesn't leave the whole night unchecked. */
const NOTE_MS = 20 * 60_000;
/** Yahoo's newest minute can be a little behind: a run right at the shut could take a trade that wasn't the last. */
const SETTLE_MS = 4 * 60_000;

export function isSavedGapAlerts(v: unknown): v is SavedGapAlerts {
  if (!v || typeof v !== 'object') return false;
  const { at, open, state, seen, multipliers, refs, missed, events } = v as Partial<SavedGapAlerts>;
  return typeof at === 'number' && typeof open === 'string' && !!state && typeof state === 'object' && !!seen && typeof seen === 'object' && !!multipliers && typeof multipliers === 'object' && !!refs && typeof refs.open === 'string' && !!refs.prices && !!missed && typeof missed === 'object' && !Array.isArray(missed) && Array.isArray(events);
}

/** Once the market is shut, asks Yahoo for each deep stock's last after-hours trade, and in the next 4 hours again for the
 *  stocks still without one (its minute bars are read back 4 hours, lib/market/tape.ts). Only here: a price from before
 *  the shut may not be the last one, and measuring against it alerted on moves the stock had made too (reviews of #315). */
async function catchLast(prev: SavedGapAlerts | null, rows: TapeResult['rows'], now: number): Promise<SavedGapAlerts | null> {
  const shutAt = shutSince(now);
  if (shutAt == null) return prev;
  const open = getNextOpen(new Date(now)).toISOString();
  const due = rows.filter((r) => r.depthUsd != null && !isThinPool(r) && !(prev?.refs.open === open && prev.refs.prices[r.symbol]));
  if (!due.length) return prev;
  const late = await Promise.all(
    due.map(async (r) => {
      const c = await fetchCashPrice(r.cashTicker, true).catch(() => null);
      return { ...r, cashLastUsd: c?.postMarketPrice ?? null, cashAsOfMs: c?.postMarketAsOfMs ?? null, cashPriceType: 'after-hours' as const, cashStale: false };
    }),
  );
  return catchRefs(prev, late, shutAt);
}

/** Cron only. Returns how many new alerts were saved, 'multipliers' when it noted those before the shut, or null when
 *  nothing was saved (not the hours for it, the first minutes after the shut, a carried-over tape, too few readings, no Redis). Throws when Redis fails, so a failed
 *  read never overwrites the saved alerts. */
export async function recordGapAlerts(tape: Pick<TapeResult, 'rows' | 'error'>, now = Date.now()): Promise<number | 'multipliers' | null> {
  if (!redis || tape.error) return null;
  const state = sessionStateAt(new Date(now));
  const shut = state.startsWith('closed');
  if (!shut && !(state === 'after-hours' && sessionStateAt(new Date(now + NOTE_MS)).startsWith('closed'))) return null;
  if (shut && !sessionStateAt(new Date(now - SETTLE_MS)).startsWith('closed')) return null;
  const v = await redis.get<unknown>(KEY);
  const prev = isSavedGapAlerts(v) ? v : null;
  const next = shut ? nextGapAlerts(await catchLast(prev, tape.rows, now), tape.rows, now) : noteMultipliers(prev, tape.rows, now);
  if (!next) {
    console.error('[gap alerts] no last prices for this break, or under half of those stocks readable; nothing saved');
    return null;
  }
  await redis.set(KEY, next, { ex: TTL_S });
  return shut ? next.events.filter((e) => e.ts === now).length : 'multipliers';
}

/** The saved alerts, or null (not saved yet, or Redis failed). */
export async function getGapAlerts(): Promise<SavedGapAlerts | null> {
  if (!redis) return null;
  const v = await redis.get<unknown>(KEY).catch(() => null);
  return isSavedGapAlerts(v) ? v : null;
}

const cachedRefs = unstable_cache(
  // `_slot` only names the 10 minutes, so a copy is never served after them (Next hands out an expired one first).
  async (open: string, _slot: number) => {
    const refs = (await getGapAlerts())?.refs;
    if (refs?.open !== open) throw new Error('no last prices for this shut yet');
    return refs;
  },
  ['gapalerts-refs-v1'],
  { revalidate: 600 },
);

/** The real stocks' last trades before the shut that ends at `open`, or null: for a page, through the data cache, so
 *  views don't each read Redis. Kept per open, so another night's prices are never served, and for 10 minutes at most: the
 *  cron goes on adding stocks for hours after the shut. A miss is not cached, so until there are prices each view reads once. */
export async function getShutPrices(open: string): Promise<SavedGapAlerts['refs'] | null> {
  return cachedRefs(open, Math.floor(Date.now() / 600_000)).catch(() => null);
}
