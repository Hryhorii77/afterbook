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
  /** The widest gap seen from this alert until its level could alert again (signed, like gapBp), growing while the market
   *  is shut: `gapBp` alone says how the alert began, and a caller read it as the night's worst (2026-12-23). Missing on
   *  alerts saved before then. */
  widestBp?: number;
  /** The real stock's last after-hours trade before the market shut, and when it was (epoch ms). */
  refUsd: number;
  refAt: number;
  depthUsd: number;
  /** What the market was shut for. */
  after: BreakKind;
}

export interface Stretch {
  from: number;
  to: number;
}

export interface SavedGapAlerts {
  /** The last run that could check the gaps while the market was shut, epoch ms (0: none yet). */
  at: number;
  /** The open this break ends at (ISO): another one starts `state` afresh. */
  open: string;
  /** Per stock, the levels its gap is past now, and on which side (1 above, -1 below). */
  state: Record<string, Record<string, 1 | -1>>;
  /** Per stock, its last usable reading, in this break or an earlier one. */
  seen: Record<string, number>;
  /** Per stock, the token's multiplier at the end of after-hours: the first reading of that evening, and the open it was
   *  read before. A price caught after the shut is per share at this multiplier, not at whatever it is by then. */
  multipliers: Record<string, { open: string; value: number }>;
  /** The real stocks' last trades before the break that ends at `refs.open`, read just after the market shut. */
  refs: { open: string; prices: Record<string, { usd: number; at: number; multiplier: number }> };
  /** Per stock, the stretches over 20 minutes with the market fully shut and no usable reading, kept as long as the alerts:
   *  a night the stock (or the whole job) missed must not read as a quiet one once it is back. */
  missed: Record<string, Stretch[]>;
  events: GapAlert[];
}

type Row = Pick<TapeRow, 'symbol' | 'onchainMidUsd' | 'multiplier' | 'multiplierRead' | 'cashLastUsd' | 'cashAsOfMs' | 'cashPriceType' | 'cashStale' | 'depthUsd' | 'usdcDepthUsd' | 'stockDepthUsd'>;

const EMPTY: SavedGapAlerts = { at: 0, open: '', state: {}, seen: {}, multipliers: {}, refs: { open: '', prices: {} }, missed: {}, events: [] };
const round1 = (n: number) => Math.round(n * 10) / 10;
const nextOpenIso = (now: number) => getNextOpen(new Date(now)).toISOString();

/** Just before the market shuts, a token this many times the stock's price (or its inverse) is a split one side hasn't
 *  counted yet (3-for-2 is the smallest common one), not a gap. */
const SPLIT_RATIO = 1.4;

/** A trade older than this isn't the stock's price now. */
const REF_MAX_AGE_MS = 10 * 60_000;

/** Run in the last 20 minutes of after-hours: each token's multiplier before the market shuts. The evening's first reading
 *  stays, so a change during those minutes counts as one too. */
export function noteMultipliers(prev: SavedGapAlerts | null, rows: Row[], now: number): SavedGapAlerts {
  const base = prev ?? EMPTY;
  const open = nextOpenIso(now);
  const multipliers = { ...base.multipliers };
  for (const r of rows) {
    if (r.multiplier == null || r.multiplierRead === false || multipliers[r.symbol]?.open === open) continue;
    multipliers[r.symbol] = { open, value: r.multiplier };
  }
  return { ...base, multipliers };
}

/** Run just after the market shut at `shutAt` (gapAlertsStore.ts), with the real stocks' last after-hours trades: the
 *  prices this break is measured against. The tape's own gap while the market is shut is against the 4 pm close, so a stock
 *  that moved after hours would read as a gap all night. Only a trade in the last 10 minutes counts, never the close or an
 *  older price: the stock may have moved since (code reviews of #315). Every stock with a pool of $250k or more traded to
 *  7:56 pm or later on Dec 15-18, 2026. One without such a trade isn't checked that night. Nor is one whose multiplier was
 *  never read before the shut (a dividend would look like a gap; when this evening's reading is missing, an older one
 *  stands in, and the stock is checked only if it is unchanged), or whose token and stock are a split apart: checked here, so a real move later that night has no
 *  limit. */
export function catchRefs(prev: SavedGapAlerts | null, rows: Row[], shutAt: number): SavedGapAlerts {
  const base = prev ?? EMPTY;
  const open = nextOpenIso(shutAt);
  const prices = base.refs.open === open ? { ...base.refs.prices } : {};
  for (const r of rows) {
    if (r.cashPriceType !== 'after-hours' || r.cashStale || !(r.cashLastUsd != null && r.cashLastUsd > 0)) continue;
    const before = base.multipliers[r.symbol];
    if (r.cashAsOfMs == null || shutAt - r.cashAsOfMs > REF_MAX_AGE_MS || r.multiplierRead === false || !before) continue;
    const ratio = (r.onchainMidUsd ?? 0) / r.cashLastUsd;
    if (ratio >= SPLIT_RATIO || ratio <= 1 / SPLIT_RATIO) continue;
    prices[r.symbol] = { usd: r.cashLastUsd, at: r.cashAsOfMs, multiplier: before.value };
  }
  return { ...base, refs: { open, prices } };
}

/** The token's multiplier was read and isn't the one from before the market shut: a split or a dividend took effect. */
const multiplierMoved = (r: Pick<Row, 'multiplier' | 'multiplierRead'>, before: number) =>
  r.multiplierRead !== false && r.multiplier != null && Math.abs(r.multiplier / before - 1) > 1e-4;

/** The gap in bp against the price caught before this break, or null when it can't be trusted: no price, the token's
 *  multiplier unread, or changed since before the market shut (a split or a dividend took effect, so the two prices are no
 *  longer per the same share). */
export function gapFromRef(r: Pick<Row, 'symbol' | 'onchainMidUsd' | 'multiplier' | 'multiplierRead'>, refs: SavedGapAlerts['refs'], open: string): number | null {
  const ref = refs.open === open ? refs.prices[r.symbol] : undefined;
  if (!ref || !(r.onchainMidUsd != null && r.onchainMidUsd > 0) || r.multiplierRead === false || r.multiplier == null) return null;
  if (multiplierMoved(r, ref.multiplier)) return null;
  return (r.onchainMidUsd / ref.usd - 1) * 10_000;
}

/** The next saved value after one run while the market is shut, or null when no stock has a price to be measured against or
 *  under half of those that do could be read (the chain is down): `at` then stays old and the route answers 503, never
 *  "nothing new". A stock without such a price, or whose multiplier has changed since, is in `notChecked`;
 *  it doesn't stop the others.
 *  A stock with no usable reading (or a thin or one-sided pool) keeps its state, so a blip neither alerts nor re-arms. */
export function nextGapAlerts(prev: SavedGapAlerts | null, rows: Row[], now: number): SavedGapAlerts | null {
  const base = prev ?? EMPTY;
  const openAt = getNextOpen(new Date(now));
  const open = openAt.toISOString();
  const after = breakBefore(nyDateKey(openAt));
  const same = base.open === open;
  const state: SavedGapAlerts['state'] = same ? structuredClone(base.state) : {};
  const seen = { ...base.seen };
  const shut = shutTimes(now);
  const missed: SavedGapAlerts['missed'] = {};
  for (const [s, list] of Object.entries(base.missed)) {
    const kept = list.filter((m) => now - m.to < GAP_ALERT_KEEP_MS);
    if (kept.length) missed[s] = kept;
  }
  const events = base.events.filter((e) => now - e.ts < GAP_ALERT_KEEP_MS);
  let due = 0;
  let moved = 0;
  let read = 0;
  for (const r of rows) {
    const gap = gapFromRef(r, base.refs, open);
    // A thin pool, or a stock without a price caught for this break, doesn't count either way; an unread depth does.
    if ((r.depthUsd != null && isThinPool(r)) || base.refs.open !== open || !base.refs.prices[r.symbol]) continue;
    // Read fine, only not comparable any more: not a failed read, so it mustn't stop the other stocks' night.
    if (multiplierMoved(r, base.refs.prices[r.symbol].multiplier)) {
      moved++;
      continue;
    }
    due++;
    if (gap == null || r.depthUsd == null) continue;
    read++;
    const gone = unread(seen[r.symbol] ?? 0, now, shut);
    if (gone.length) missed[r.symbol] = [...(missed[r.symbol] ?? []), ...gone];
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
      const gapBp = round1(gap);
      events.push({ ts: now, symbol: r.symbol, levelBp: level, gapBp, widestBp: gapBp, refUsd: ref.usd, refAt: ref.at, depthUsd: Math.round(r.depthUsd), after });
    }
    // Each level still past: its newest alert (this break's, as `state` starts afresh with one) keeps the widest gap.
    for (const level of Object.keys(past).map(Number)) {
      const i = events.findLastIndex((e) => e.symbol === r.symbol && e.levelBp === level);
      const widest = events[i]?.widestBp;
      if (widest != null && abs > Math.abs(widest)) events[i] = { ...events[i], widestBp: round1(gap) };
    }
    if (!Object.keys(past).length) delete state[r.symbol];
  }
  if (!(due + moved) || read * 2 < due) return null;
  return { at: now, open, state, seen, multipliers: base.multipliers, refs: base.refs, missed, events: events.slice(-MAX_EVENTS) };
}

const LATE_MS = 20 * 60_000;
const STEP_MS = 5 * 60_000;
const isShut = (ms: number) => sessionStateAt(new Date(ms)).startsWith('closed');

/** When the market was fully shut in the week up to `now` (sessions change on 5-minute marks). */
function shutTimes(now: number): Stretch[] {
  const out: Stretch[] = [];
  for (let t = Math.floor((now - GAP_ALERT_KEEP_MS) / STEP_MS) * STEP_MS; t < now; t += STEP_MS) {
    if (!isShut(t)) continue;
    const last = out[out.length - 1];
    if (last?.to === t) last.to = t + STEP_MS;
    else out.push({ from: t, to: t + STEP_MS });
  }
  return out;
}

/** The stretches over 20 minutes with the market fully shut between a stock's last usable reading (0: none yet, so the
 *  whole week) and `to`. */
function unread(last: number, to: number, shut: Stretch[]): Stretch[] {
  return shut.map((s) => ({ from: Math.max(s.from, last), to: Math.min(s.to, to) })).filter((s) => s.to - s.from > LATE_MS);
}

/** When the market shut for the night now under way, or null if that is over 4 hours ago (or it isn't shut). */
export function shutSince(now: number): number | null {
  let t = Math.floor(now / STEP_MS) * STEP_MS;
  if (!isShut(t)) return null;
  for (let i = 0; i < 48; i++, t -= STEP_MS) if (!isShut(t - STEP_MS)) return t;
  return null;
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

/** Per stock, the stretches after `since` when it couldn't be checked (a pool under $250k, a price that couldn't be read, a
 *  split, or the whole job missing), the one still going on now included: no alert then means nothing. */
export function notChecked(saved: SavedGapAlerts, symbols: string[], since: number, now: number): Record<string, Stretch[]> {
  const shut = shutTimes(now);
  const out: Record<string, Stretch[]> = {};
  for (const s of symbols) {
    const list = [...(saved.missed[s] ?? []), ...unread(saved.seen[s] ?? 0, now, shut)].filter((m) => m.to > since);
    if (list.length) out[s] = list;
  }
  return out;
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

export interface SinceShut {
  refUsd: number;
  refAt: number;
  /** The real stock's move since `refAt`; null until it has traded again (all night, and until its first pre-market trade),
   *  or when its price can't be read. */
  stockBp: number | null;
  /** The token's move against the same price. */
  tokenBp: number;
}

/** How far the stock and its token have each moved from the last price caught before a shut. By day the gap is against the
 *  stock's price now, so a gap that closed doesn't say which of the two moved: a caller read "the gaps compressed" as Base
 *  recovering when the stocks had fallen to meet it (2026-12-23). Null without a price from the latest shut (the saved one is
 *  the night before's until the new one is caught, and all night if none is), when the token's price or multiplier can't be
 *  read, when the multiplier has changed since, or when token and stock are a split apart (one side has counted it). */
export function sinceShut(r: Row | undefined, refs: SavedGapAlerts['refs'], now: number): SinceShut | null {
  const ref = refs.prices[r?.symbol ?? ''];
  const tokenBp = r && gapFromRef(r, refs, refs.open);
  const shutAt = shutTimes(now).at(-1)?.from;
  if (!r || !ref || tokenBp == null || shutAt == null || ref.at < shutAt - REF_MAX_AGE_MS) return null;
  const traded = !r.cashStale && r.cashLastUsd != null && r.cashLastUsd > 0 && r.cashAsOfMs != null && r.cashAsOfMs > ref.at;
  const ratio = traded ? r.onchainMidUsd! / r.cashLastUsd! : 1;
  if (ratio >= SPLIT_RATIO || ratio <= 1 / SPLIT_RATIO) return null;
  return { refUsd: ref.usd, refAt: ref.at, stockBp: traded ? round1((r.cashLastUsd! / ref.usd - 1) * 10_000) : null, tokenBp: round1(tokenBp) };
}

export const GAP_ALERTS_NOTE =
  'Each alert is one time a stock’s gap on Base passed the level while the US market was fully shut, seen by a check every 5 minutes, in a pool of at least $250k. The gap is against refUsd, the real stock’s last after-hours trade before the market shut (refAt is its time, in the last 10 minutes); without one the stock is not checked that night. The same level alerts again only after the gap falls to 80% of it, changes side, or a new break begins. gapBp is the gap when the level was passed; widestBp is the widest it has got so far, until that level can alert again; it can grow after this answer while the market is shut, so for the final figures of a night, weekend or holiday ask again once pre-market starts, at 4 am New York on the day of session.nextOpen, with since set to an alert’s refAt (null on alerts from before Dec 23, 2026). now is the gap at this moment, against the price named in now.against: the same last after-hours price until the stock trades again, then its own current price (regular before the open means the 4 pm close, given only for a stock without a price from the shut); null when no current price could be read. So a small gap now can mean the stock moved to the token, not the token back: sinceShut gives how far each has moved from its own refUsd, the price from the latest shut (stockBp is null until the stock trades again, or when its price can’t be read; the whole of it is null without a price from that shut, or around a split or dividend). past is what the stock did at earlier opens, measured from the 4 pm close: past behaviour, not a forecast or advice. notChecked lists, per stock, the times after since when it could not be checked: no alert then does not mean no gap. Trading a gap is a bet that it closes, not arbitrage.';
