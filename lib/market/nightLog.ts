// Two weeks of nights, to decide on 2027-01-12 whether the trade plan should measure from Chainlink's night price instead of
// the last close (owner, 2026-12-29). Once per night hour, for each stock with a feed: the gap from the close, the gap from
// the night price, and what the plan would say from each; then the stock's official opening price. Nothing reads it on the
// site and nothing trades on it: `npm run night-log` prints the answer. No wallet is in it.
//
// Redis: one hash. A night hour is one write for all stocks (HSETNX: the first run of the hour wins, a second is refused),
// so about 8 to 16 requests a night and 2 to 4 at the open, and none after LOG_UNTIL.
import { redis } from '../server/redis';
import { CHAINLINK_FEEDS } from './chainlink';
import { getNextOpen, getSessionInfo, isNightSession } from './marketClock';
import { fetchCashPrice, type TapeResult } from './tape';
import { screen, type PlanInput, type Verdict } from '../agent/plan';
import { PLAN_DEFAULTS } from '../agent/limits';
import { getStock } from '../stocks/tokens';

export const NIGHT_LOG_KEY = 'nightlog:v1';
/** After the open of the day the owner decides on. */
export const LOG_UNTIL = Date.parse('2027-01-12T18:00:00Z');
const TTL_S = 60 * 24 * 60 * 60;
/** Two 5-minute runs may write an hour, so one missed run doesn't lose it. */
const HOUR_WINDOW_MIN = 10;
/** The opening price is asked for in the first half hour, once Yahoo's day bar has it. */
const OPEN_FROM_MS = 5 * 60_000;
const OPEN_TO_MS = 30 * 60_000;

/** USD per share, bp to one decimal. */
export interface NightEntry {
  close: number;
  /** Null: the feed hasn't moved since the close (or is paused or unread), so the plan has only the close. */
  night: number | null;
  mid: number;
  closeBp: number;
  nightBp: number | null;
  /** What the plan says now (from the close, with its night check), and what it would say measuring from the night price. */
  plan: Verdict;
  planByNight: Verdict | null;
}
export type NightHour = { at: number; stocks: Record<string, NightEntry> };
export type NightOpen = { at: number; opens: Record<string, number> };

const round = (n: number, d: number) => Number(n.toFixed(d));
const SYMBOLS = Object.keys(CHAINLINK_FEEDS);
/** The plan's own checks at its default limits. */
const INPUT: PlanInput = { symbols: SYMBOLS, budgetUsd: 1000, maxPremiumBp: PLAN_DEFAULTS.maxPremiumBp, maxCostBp: PLAN_DEFAULTS.maxCostBp, earningsDays: PLAN_DEFAULTS.earningsDays, note: '' };

/** Pure: one hour's entries. A stock without a fresh price is left out. */
export function nightEntries(tape: Pick<TapeResult, 'rows' | 'session'>): Record<string, NightEntry> {
  const now = screen(INPUT, tape);
  // The same checks as if the night price were the close, and so without the night check on top.
  const nightPrice = new Map(now.flatMap((l) => (l.night ? [[l.symbol, l.night.priceUsd] as const] : [])));
  const byNight = new Map(
    screen(INPUT, { ...tape, rows: tape.rows.map((r) => (nightPrice.has(r.symbol) ? { ...r, closeUsd: nightPrice.get(r.symbol)!, overnight: null, chainlink: null } : r)) }).map((l) => [l.symbol, l.verdict]),
  );
  const out: Record<string, NightEntry> = {};
  for (const leg of now) {
    const row = tape.rows.find((r) => r.symbol === leg.symbol)!;
    if (row.cashStale || row.closeUsd == null || leg.gapBp == null || leg.priceUsd == null) continue;
    out[leg.symbol] = {
      close: row.closeUsd,
      night: leg.night ? round(leg.night.priceUsd, 4) : null,
      mid: round(leg.priceUsd, 4),
      closeBp: round(leg.gapBp, 1),
      nightBp: leg.night ? round(leg.night.gapBp, 1) : null,
      plan: leg.verdict,
      planByNight: leg.night ? byNight.get(leg.symbol)! : null,
    };
  }
  return out;
}

async function save(field: string, value: NightHour | NightOpen): Promise<boolean> {
  if ((await redis!.hsetnx(NIGHT_LOG_KEY, field, value)) !== 1) return false;
  await redis!.expire(NIGHT_LOG_KEY, TTL_S);
  return true;
}

/** Cron only (/api/cron/alerts). Says what it saved, or null. Never throws: this is bookkeeping. */
export async function recordNightLog(tape: Pick<TapeResult, 'rows' | 'session' | 'error'>, now = Date.now()): Promise<'hour' | 'open' | null> {
  if (!redis || now > LOG_UNTIL) return null;
  try {
    const at = new Date(now);
    const [hour, minute] = getSessionInfo(at).nyTime.split(':');
    if (isNightSession(at)) {
      if (tape.error || !tape.session.state.startsWith('closed') || Number(minute) >= HOUR_WINDOW_MIN) return null;
      const stocks = nightEntries(tape);
      // Filed under the day the night leads to, so an evening and the morning after it are one night.
      const day = getSessionInfo(getNextOpen(at)).dateKey;
      return Object.keys(stocks).length && (await save(`${day}|${hour}`, { at: now, stocks })) ? 'hour' : null;
    }
    const { state, dateKey } = getSessionInfo(at);
    const openedAt = getNextOpen(new Date(now - OPEN_TO_MS)).getTime();
    if (state !== 'open' || now - openedAt < OPEN_FROM_MS || now - openedAt > OPEN_TO_MS) return null;
    const field = `${dateKey}|open`;
    if (await redis.hexists(NIGHT_LOG_KEY, field)) return null;
    const prices = await Promise.all(
      SYMBOLS.map(async (s) => {
        const cash = await fetchCashPrice(getStock(s)!.cashTicker).catch(() => null);
        // Only once Yahoo has a trade from today: before it, the day bar is yesterday's.
        return cash?.openUsd != null && cash.asOfMs >= openedAt ? ([s, cash.openUsd] as const) : null;
      }),
    );
    const opens = Object.fromEntries(prices.filter((p) => p != null));
    // Some still missing: the next run tries again, and the last one saves what there is.
    const last = now - openedAt > OPEN_TO_MS - 6 * 60_000;
    if (!Object.keys(opens).length || (Object.keys(opens).length < SYMBOLS.length && !last)) return null;
    return (await save(field, { at: now, opens })) ? 'open' : null;
  } catch (err) {
    console.error('[night log] not saved', err instanceof Error ? err.message : err);
    return null;
  }
}

export interface NightLogSummary {
  /** Nights with an opening price and a night price; and those where the night price was nearer for most of the stocks. */
  nights: number;
  nightsNightNearer: number;
  /** The same per stock and night. Both use the last hour logged that night. */
  stockNights: number;
  stockNightsNightNearer: number;
  medianMissNightPct: number | null;
  medianMissClosePct: number | null;
  /** Stock-hours with both prices, and those where the plan would have said something else from the night price. */
  hours: number;
  planDiffers: number;
  perNight: { day: string; stocks: number; nightNearer: number }[];
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Pure: which price was nearer the open, from the whole hash. */
export function summarizeNightLog(log: Record<string, NightHour | NightOpen>): NightLogSummary {
  const last = new Map<string, { at: number; close: number; night: number }>(); // "day|symbol"
  let hours = 0;
  let planDiffers = 0;
  for (const [field, v] of Object.entries(log)) {
    if (!('stocks' in v)) continue;
    const day = field.split('|')[0];
    for (const [symbol, e] of Object.entries(v.stocks)) {
      if (e.night == null) continue;
      hours++;
      if (e.plan !== e.planByNight) planDiffers++;
      const key = `${day}|${symbol}`;
      if ((last.get(key)?.at ?? 0) < v.at) last.set(key, { at: v.at, close: e.close, night: e.night });
    }
  }
  const missNight: number[] = [];
  const missClose: number[] = [];
  const perNight: NightLogSummary['perNight'] = [];
  for (const [field, v] of Object.entries(log).sort(([a], [b]) => a.localeCompare(b))) {
    if (!('opens' in v)) continue;
    const day = field.split('|')[0];
    let stocks = 0;
    let nightNearer = 0;
    for (const [symbol, open] of Object.entries(v.opens)) {
      const p = last.get(`${day}|${symbol}`);
      if (!p) continue;
      const [n, c] = [Math.abs(p.night / open - 1) * 100, Math.abs(p.close / open - 1) * 100];
      missNight.push(n);
      missClose.push(c);
      stocks++;
      if (n < c) nightNearer++;
    }
    if (stocks) perNight.push({ day, stocks, nightNearer });
  }
  return {
    nights: perNight.length,
    nightsNightNearer: perNight.filter((n) => n.nightNearer * 2 > n.stocks).length,
    stockNights: missNight.length,
    stockNightsNightNearer: perNight.reduce((s, n) => s + n.nightNearer, 0),
    medianMissNightPct: median(missNight),
    medianMissClosePct: median(missClose),
    hours,
    planDiffers,
    perNight,
  };
}
