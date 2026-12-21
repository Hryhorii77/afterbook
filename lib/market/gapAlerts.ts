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
  /** The gap then: positive = the token above `refUsd`. */
  gapBp: number;
  /** The real stock's last trade before the market shut, and whether that was after-hours or the close. */
  refUsd: number;
  against: RefKind;
  depthUsd: number;
  /** What the market was shut for. */
  after: BreakKind;
}

export type RefKind = 'after-hours' | 'close';

export interface SavedGapAlerts {
  /** The last run that could check the gaps while the market was shut, epoch ms (0: none yet). */
  at: number;
  /** The open this break ends at (ISO): another one starts `state` and `seen` afresh. */
  open: string;
  /** Per stock, the levels its gap is past now, and on which side (1 above, -1 below). */
  state: Record<string, Record<string, 1 | -1>>;
  /** Per stock, its last usable reading in this break. */
  seen: Record<string, number>;
  /** The real stocks' last prices before the break that ends at `refs.open`, caught during after-hours. */
  refs: { open: string; prices: Record<string, { usd: number; kind: RefKind; multiplier: number }> };
  /** Stretches over 20 minutes with the market fully shut and no good run, kept as long as the alerts: a missed night
   *  must not read as a quiet one once the job is back. */
  missed: { from: number; to: number }[];
  events: GapAlert[];
}

type Row = Pick<TapeRow, 'symbol' | 'onchainMidUsd' | 'multiplier' | 'multiplierRead' | 'cashLastUsd' | 'cashPriceType' | 'cashStale' | 'depthUsd' | 'usdcDepthUsd' | 'stockDepthUsd'>;

const EMPTY: SavedGapAlerts = { at: 0, open: '', state: {}, seen: {}, refs: { open: '', prices: {} }, missed: [], events: [] };
const nextOpenIso = (now: number) => getNextOpen(new Date(now)).toISOString();

/** During after-hours: the real stocks' prices now, the ones the coming break is measured against. The tape's own gap
 *  while the market is shut is against the 4 pm close, so a stock that moved after hours would read as a gap all night
 *  (code review of #315). A stock with no after-hours trade keeps its close; one that couldn't be read keeps what an
 *  earlier run caught, or has no reference and isn't checked. */
export function catchRefs(prev: SavedGapAlerts | null, rows: Row[], now: number): SavedGapAlerts {
  const base = prev ?? EMPTY;
  const open = nextOpenIso(now);
  const prices = base.refs.open === open ? { ...base.refs.prices } : {};
  for (const r of rows) {
    if (r.cashStale || !(r.cashLastUsd != null && r.cashLastUsd > 0) || r.multiplier == null || r.multiplierRead === false) continue;
    // A failed minute-bar read falls back to the close: never let it replace an after-hours price already caught.
    if (r.cashPriceType !== 'after-hours' && prices[r.symbol]?.kind === 'after-hours') continue;
    prices[r.symbol] = { usd: r.cashLastUsd, kind: r.cashPriceType === 'after-hours' ? 'after-hours' : 'close', multiplier: r.multiplier };
  }
  return { ...base, refs: { open, prices } };
}

/** A price this many times the other (or its inverse) is a split one side hasn't counted yet (3-for-2 is the smallest
 *  common one), not a gap. */
const SPLIT_RATIO = 1.4;

/** The gap in bp against the price caught before this break, or null when it can't be trusted: no price, the token's
 *  multiplier unread, or changed since the price was caught (a split or a dividend took effect, so the two prices are no
 *  longer per the same share), or a ratio only a split explains. */
export function gapFromRef(r: Pick<Row, 'symbol' | 'onchainMidUsd' | 'multiplier' | 'multiplierRead'>, refs: SavedGapAlerts['refs'], open: string): number | null {
  const ref = refs.open === open ? refs.prices[r.symbol] : undefined;
  if (!ref || !(r.onchainMidUsd != null && r.onchainMidUsd > 0) || r.multiplierRead === false || r.multiplier == null) return null;
  if (Math.abs(r.multiplier / ref.multiplier - 1) > 1e-4) return null;
  const ratio = r.onchainMidUsd / ref.usd;
  return ratio >= SPLIT_RATIO || ratio <= 1 / SPLIT_RATIO ? null : (ratio - 1) * 10_000;
}

/** The next saved value after one run while the market is shut, or null when under half the stocks could be read (the
 *  real prices weren't caught, or the chain is down): `at` then stays old and the route answers 503, never "nothing new".
 *  A stock with no usable reading (or a thin or one-sided pool) keeps its state, so a blip neither alerts nor re-arms. */
export function nextGapAlerts(prev: SavedGapAlerts | null, rows: Row[], now: number): SavedGapAlerts | null {
  const base = prev ?? EMPTY;
  const openAt = getNextOpen(new Date(now));
  const open = openAt.toISOString();
  const after = breakBefore(nyDateKey(openAt));
  const same = base.open === open;
  const state: SavedGapAlerts['state'] = same ? structuredClone(base.state) : {};
  const seen = same ? { ...base.seen } : {};
  const fresh: GapAlert[] = [];
  let read = 0;
  for (const r of rows) {
    const gap = gapFromRef(r, base.refs, open);
    if (gap == null || r.depthUsd == null) continue;
    read++;
    if (isThinPool(r)) continue;
    seen[r.symbol] = now;
    const ref = base.refs.prices[r.symbol];
    const side = gap < 0 ? -1 : 1;
    const abs = Math.abs(gap);
    const past = (state[r.symbol] ??= {});
    for (const level of GAP_ALERT_LEVELS) {
      // Past the level on the other side is a new gap, not the old one still open.
      if (past[level] && (past[level] !== side || abs <= level * GAP_REARM)) delete past[level];
      if (past[level] || abs <= level) continue;
      past[level] = side;
      fresh.push({ ts: now, symbol: r.symbol, levelBp: level, gapBp: Math.round(gap * 10) / 10, refUsd: ref.usd, against: ref.kind, depthUsd: Math.round(r.depthUsd), after });
    }
    if (!Object.keys(past).length) delete state[r.symbol];
  }
  if (!rows.length || read * 2 < rows.length) return null;
  const events = [...base.events.filter((e) => now - e.ts < GAP_ALERT_KEEP_MS), ...fresh].slice(-MAX_EVENTS);
  const missed = [...base.missed.filter((m) => now - m.to < GAP_ALERT_KEEP_MS), ...missedSince(base.at, now)];
  return { at: now, open, state, seen, refs: base.refs, missed, events };
}

const LATE_MS = 20 * 60_000;
const STEP_MS = 5 * 60_000;
const isShut = (ms: number) => sessionStateAt(new Date(ms)).startsWith('closed');

/** The stretches over 20 minutes with the market fully shut between the last good run and this one. The first run ever
 *  has a week behind it that nobody checked. */
function missedSince(last: number, now: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let from: number | null = null;
  const close = (to: number) => {
    if (from != null && to - from > LATE_MS) out.push({ from, to });
    from = null;
  };
  for (let t = Math.max(last, now - GAP_ALERT_KEEP_MS); t < now; t += STEP_MS) {
    if (isShut(t)) from ??= t;
    else close(t);
  }
  close(now);
  return out;
}

/** The job is behind: no good run in the last 20 minutes of the time the market was last fully shut, up to now. During
 *  the day that is the end of last night, so a night the job missed is never "nothing new" in the morning either. In
 *  the first 20 minutes of a new break, the break before it still decides. */
export function gapAlertsBehind(saved: Pick<SavedGapAlerts, 'at'>, now: number): boolean {
  let t = isShut(now - LATE_MS) ? now : now - LATE_MS;
  // The market is never fully shut for less than a night: at most 16 hours back (4 am to 8 pm).
  for (let i = 0; i < 17 * 12 && !isShut(t); i++) t -= STEP_MS;
  return saved.at < t - LATE_MS;
}

/** The asked-for stocks with no usable reading in the last 20 minutes of the saved run (a pool under $250k, or a price
 *  that couldn't be read): no alert for them means nothing. */
export function notChecked(saved: SavedGapAlerts, symbols: string[]): string[] {
  return symbols.filter((s) => !(saved.seen[s] >= saved.at - LATE_MS));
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
  'Each alert is one time a stock’s gap on Base passed the level while the US market was fully shut, seen by a check every 5 minutes, in a pool of at least $250k. The gap is against refUsd, the real stock’s last price before the market shut: its last after-hours price, or the 4 pm close if none was seen (against says which). The same level alerts again only after the gap falls to 80% of it, changes side, or a new break begins. now is the gap at this moment and may be far from the alert’s. past is what the stock did at earlier opens, measured from the 4 pm close: past behaviour, not a forecast or advice. stocksNotChecked lists the stocks that could not be checked at the last run, and timesNotChecked the times since yours when none were: no alert then does not mean no gap. Trading a gap is a bet that it closes, not arbitrage.';
