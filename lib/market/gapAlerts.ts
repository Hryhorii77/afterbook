// Off-hours gap alerts for agents (2026-12-22, from an x402 caller's feedback): while the US market is fully shut, the
// 5-minute alerts cron notes each time a stock's gap on Base passes a level, and /api/v1/x402/gap-alerts answers "what is
// new since my last check". Pure rules here; the Redis key is in gapAlertsStore.ts. Read-only data: never a signal to any
// trade path, never a forecast.
import { getNextOpen, nyDateKey, sessionStateAt } from './marketClock';
import { isThinPool } from './liquidity';
import { breakBefore, type BreakKind } from './openGaps';
import { GAP_ALERT_DEFAULT_BP, GAP_ALERT_LEVELS } from './gapAlertLevels';
import type { TapeRow } from './tape';

/** After an alert the gap must fall to this share of the level before the same level can alert again (the Telegram rules'
 *  REARM_RATIO). */
export const GAP_REARM = 0.8;
export const GAP_ALERT_KEEP_MS = 7 * 86_400_000;
const MAX_EVENTS = 1500;
const MAX_SYMBOLS = 10;

export interface GapAlert {
  /** When the cron saw it, epoch ms (up to 5 minutes after the pool moved). */
  ts: number;
  symbol: string;
  /** The level passed; one alert per level, so a jump from 0.5% to 3.2% is four. */
  levelBp: number;
  /** The gap then: positive = the token above the real stock's last price. */
  gapBp: number;
  depthUsd: number;
  /** What the market was shut for. */
  after: BreakKind;
}

export interface SavedGapAlerts {
  /** The last run while the market was shut, epoch ms. */
  at: number;
  /** The open this break ends at: another one starts the state afresh. */
  open: string;
  /** Per stock, the levels its gap is past now, and on which side (1 above, -1 below). */
  state: Record<string, Record<string, 1 | -1>>;
  events: GapAlert[];
}

type Row = Pick<TapeRow, 'symbol' | 'basisBp' | 'cashStale' | 'depthUsd' | 'usdcDepthUsd' | 'stockDepthUsd'>;

/** The next saved value after one run while the market is shut. A stock with no usable reading (no price, a stale real
 *  price, a thin or one-sided pool) keeps its state, so a blip neither alerts nor re-arms. */
export function nextGapAlerts(prev: SavedGapAlerts | null, rows: Row[], now: number): SavedGapAlerts {
  const openAt = getNextOpen(new Date(now));
  const open = openAt.toISOString();
  const after = breakBefore(nyDateKey(openAt));
  const state: SavedGapAlerts['state'] = prev?.open === open ? structuredClone(prev.state) : {};
  const fresh: GapAlert[] = [];
  for (const r of rows) {
    if (r.basisBp == null || !Number.isFinite(r.basisBp) || r.cashStale || r.depthUsd == null || isThinPool(r)) continue;
    const side = r.basisBp < 0 ? -1 : 1;
    const abs = Math.abs(r.basisBp);
    const past = (state[r.symbol] ??= {});
    for (const level of GAP_ALERT_LEVELS) {
      // Past the level on the other side is a new gap, not the old one still open.
      if (past[level] && (past[level] !== side || abs <= level * GAP_REARM)) delete past[level];
      if (past[level] || abs <= level) continue;
      past[level] = side;
      fresh.push({ ts: now, symbol: r.symbol, levelBp: level, gapBp: Math.round(r.basisBp * 10) / 10, depthUsd: Math.round(r.depthUsd), after });
    }
    if (!Object.keys(past).length) delete state[r.symbol];
  }
  const events = [...(prev?.events ?? []).filter((e) => now - e.ts < GAP_ALERT_KEEP_MS), ...fresh].slice(-MAX_EVENTS);
  return { at: now, open, state, events };
}

/** The job is behind: the market has been shut for 20 minutes and no run in that time was saved. */
export function gapAlertsBehind(saved: Pick<SavedGapAlerts, 'at'>, now: number): boolean {
  const then = now - 20 * 60_000;
  return sessionStateAt(new Date(now)).startsWith('closed') && sessionStateAt(new Date(then)).startsWith('closed') && saved.at < then;
}

export interface GapAlertsQuery {
  symbols: string[];
  minBp: number;
  since: number;
}

/** The query, or a message for a free 400. `resolve` gives a tracked stock's own symbol. */
export function parseGapAlerts(params: URLSearchParams, resolve: (s: string) => string | null, now = Date.now()): GapAlertsQuery | string {
  const symbols: string[] = [];
  for (const raw of (params.get('symbols') ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const s = resolve(raw);
    if (!s) return `unknown symbol: ${raw.slice(0, 20)}`;
    if (!symbols.includes(s)) symbols.push(s);
  }
  if (symbols.length > MAX_SYMBOLS) return `at most ${MAX_SYMBOLS} symbols`;
  const min = params.get('minBp') || String(GAP_ALERT_DEFAULT_BP);
  if (!(GAP_ALERT_LEVELS as readonly number[]).map(String).includes(min)) return `minBp must be one of: ${GAP_ALERT_LEVELS.join(', ')}`;
  const sinceRaw = params.get('since');
  const since = sinceRaw ? Number(sinceRaw) : now - 86_400_000;
  // Seconds instead of milliseconds would silently mean "since 1970".
  if (!Number.isInteger(since) || since < 1_600_000_000_000 || since > now + 60_000) return 'since must be a time in epoch milliseconds, not in the future (pass back nextSince from the last answer)';
  return { symbols, minBp: Number(min), since: Math.max(since, now - GAP_ALERT_KEEP_MS) };
}

/** The alerts asked for, oldest first: this level only (each level has its own), after `since`. Without symbols, `held`
 *  stocks (new listings kept out of automatic picks) are left out; naming one includes it. */
export function selectGapAlerts(saved: SavedGapAlerts, q: GapAlertsQuery, held: (symbol: string) => boolean): GapAlert[] {
  return saved.events.filter((e) => e.levelBp === q.minBp && e.ts > q.since && (q.symbols.length ? q.symbols.includes(e.symbol) : !held(e.symbol)));
}

export const GAP_ALERTS_NOTE =
  'Each alert is one time a stock’s gap on Base passed the level while the US market was fully shut, seen by a check every 5 minutes, against the stock’s last after-hours or closing price, in a pool of at least $250k. The same level alerts again only after the gap falls to 80% of it, or in a new break. now is the gap at this moment and may be far from the alert’s. past is what the stock did at earlier opens: past behaviour, not a forecast or advice. Trading a gap is a bet that it closes, not arbitrage.';
