// What the pool said while the US market was shut, and what the stock did when it reopened (2026-12-18; Bankr's question
// on 2026-11-26: where the pool sits over a weekend, and what happens at the open). For each open over the last 30 days:
// the gap at the last sample while the market was fully shut (the pool against the stock's last after-hours or closing
// price: the pool's "call"), then how far the real stock actually moved from that price by 30 and 90 minutes after
// 9:30 ET, and the gap left then. The real stock's price at a sample is the pool's price over (1 + gap): the alerts cron
// records both series with the same timestamp (hist:<SYMBOL> in history.ts, price:<SYMBOL> in volatility.ts).
// Past behaviour from 5-minute samples, data only: never a signal to any trade path, never a forecast. Pure functions;
// the daily discover-tokens cron computes every stock's opens into one key (openGapsStore.ts).
import { isTradingDay, nyDateKey, nyOpenInstant, sessionStateAt } from './marketClock';
import { TAPE_MAIN_DEPTH_USD } from './liquidity';
import type { HistorySample } from './history';
import type { PriceSample } from './volatilityMath';

/** What the market was shut for before this open. */
export type BreakKind = 'overnight' | 'weekend' | 'holiday';

export interface OpenGap {
  /** The NY trading day, YYYY-MM-DD. */
  date: string;
  after: BreakKind;
  /** The last sample while the market was fully shut (not pre-market): when, the gap in bp against the stock's last
   *  price, and whether the pool held under $250k then (null before depth was recorded). */
  call: { ts: number; gapBp: number; thinPool: boolean | null };
  /** How far the real stock moved from that last price, in bp, by 30 and 90 minutes after the open (null: no sample). */
  stockMove30Bp: number | null;
  stockMove90Bp: number | null;
  /** stockMove30Bp as a percent of the call: 100 = the stock moved exactly as far as the pool said; over 100 further;
   *  negative the other way. Null when the call was under 5 bp, or no sample. */
  followedPct30: number | null;
  /** The gap left 30 and 90 minutes after the open, against the live price. */
  gapAt30Bp: number | null;
  gapAt90Bp: number | null;
}

export interface OpenGapSummary {
  opens: number;
  /** Opens whose call was at least CALL_MIN_BP with the pool not thin, the ones the next three numbers are over. */
  calls: number;
  /** Of those, the stock moved the way the pool said by 30 minutes in. */
  sameDirectionPct: number | null;
  medianFollowedPct30: number | null;
  medianAbsCallBp: number | null;
  /** Over every open: the median gap left 30 minutes in. */
  medianAbsGapAt30Bp: number | null;
}

/** A call smaller than this says nothing about direction (the gap's ordinary noise during the day is ~5-10 bp). */
export const CALL_MIN_BP = 10;
const FOLLOWED_MIN_BP = 5;

/** Sent with every answer (the paid route), so the numbers are never read as a forecast. */
export const OPEN_GAPS_NOTE =
  'Past behaviour over the last 30 days of 5-minute samples, not a forecast or advice. call is the gap at the last sample while the US market was fully shut, against the stock’s last 4 pm close (so a move the stock itself made after hours is part of it); stockMove is how far the real stock then moved from that price by 30 and 90 minutes after the 9:30 ET open. Summaries count calls of at least ' +
  `${CALL_MIN_BP} bp made while the pool held at least $250k. Trading a gap is a bet that it closes, not arbitrage: nothing can be hedged until the market opens.`;

/** How far back from the open the last closed-market sample may be (a long weekend is three days, plus margin). */
const CALL_LOOKBACK_MS = 4 * 86_400_000;
const POST_OPEN_TOLERANCE_MS = 15 * 60_000;

const round1 = (n: number) => Math.round(n * 10) / 10;
const weekdayOf = (dateKey: string) => new Date(`${dateKey}T12:00:00.000Z`).getUTCDay();
const dayBefore = (dateKey: string) => new Date(Date.parse(`${dateKey}T12:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);

/** What the market was shut for before `dateKey`'s open: the days between it and the trading day before. */
export function breakBefore(dateKey: string): BreakKind {
  let d = dayBefore(dateKey);
  let skipped = 0;
  let holiday = false;
  for (let i = 0; i < 10 && !isTradingDay(d, weekdayOf(d)); i++) {
    skipped++;
    const w = weekdayOf(d);
    if (w !== 0 && w !== 6) holiday = true;
    d = dayBefore(d);
  }
  return skipped === 0 ? 'overnight' : holiday ? 'holiday' : 'weekend';
}

interface Joined {
  ts: number;
  gapBp: number;
  /** The real stock's price the gap was measured against. */
  stockUsd: number;
  thinPool: boolean | null;
}

/** The two series joined on their shared timestamps. */
export function joinSamples(gaps: HistorySample[], prices: PriceSample[]): Joined[] {
  const px = new Map(prices.map((p) => [p.ts, p.priceUsd]));
  const out: Joined[] = [];
  for (const g of gaps) {
    const mid = px.get(g.ts);
    if (!(mid != null && mid > 0) || !Number.isFinite(g.basisBp) || g.basisBp <= -10_000) continue;
    out.push({ ts: g.ts, gapBp: g.basisBp, stockUsd: mid / (1 + g.basisBp / 10_000), thinPool: g.depthUsd == null ? null : g.depthUsd < TAPE_MAIN_DEPTH_USD });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

function nearest(samples: Joined[], t: number): Joined | null {
  let best: Joined | null = null;
  for (const s of samples) if (Math.abs(s.ts - t) <= POST_OPEN_TOLERANCE_MS && (!best || Math.abs(s.ts - t) < Math.abs(best.ts - t))) best = s;
  return best;
}

/** Every open with a closed-market call and at least one sample after it, oldest first. An open whose 90-minute mark
 *  (plus tolerance) hasn't passed by `now` is left out, so a saved entry never changes. */
export function openGaps(gaps: HistorySample[], prices: PriceSample[], now = Date.now()): OpenGap[] {
  const joined = joinSamples(gaps, prices);
  const days = new Set<string>();
  for (const s of joined) {
    const k = nyDateKey(new Date(s.ts));
    if (isTradingDay(k, weekdayOf(k))) days.add(k);
  }
  const out: OpenGap[] = [];
  for (const date of [...days].sort()) {
    const open = nyOpenInstant(date).getTime();
    if (open + 90 * 60_000 + POST_OPEN_TOLERANCE_MS > now) continue;
    let call: Joined | null = null;
    for (const s of joined) {
      if (s.ts >= open) break;
      const state = sessionStateAt(new Date(s.ts));
      // A regular-hours sample ends the previous break: a call must come from the break right before this open, never
      // an older one when this night has no closed sample (review of #305).
      if (state === 'open') call = null;
      else if (open - s.ts <= CALL_LOOKBACK_MS && state.startsWith('closed')) call = s;
    }
    if (!call) continue;
    const s30 = nearest(joined, open + 30 * 60_000);
    const s90 = nearest(joined, open + 90 * 60_000);
    if (!s30 && !s90) continue;
    const move = (s: Joined | null) => (s ? round1((s.stockUsd / call!.stockUsd - 1) * 10_000) : null);
    const m30 = move(s30);
    out.push({
      date,
      after: breakBefore(date),
      call: { ts: call.ts, gapBp: round1(call.gapBp), thinPool: call.thinPool },
      stockMove30Bp: m30,
      stockMove90Bp: move(s90),
      followedPct30: m30 != null && Math.abs(call.gapBp) >= FOLLOWED_MIN_BP ? round1((m30 / call.gapBp) * 100) : null,
      gapAt30Bp: s30 ? round1(s30.gapBp) : null,
      gapAt90Bp: s90 ? round1(s90.gapBp) : null,
    });
  }
  return out;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return round1(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
}

export function summarizeOpenGaps(opens: OpenGap[]): OpenGapSummary {
  // A call made while the pool held under $250k is left out: a thin pool's price can sit stale for hours.
  const calls = opens.filter((o) => Math.abs(o.call.gapBp) >= CALL_MIN_BP && o.stockMove30Bp != null && o.call.thinPool !== true);
  return {
    opens: opens.length,
    calls: calls.length,
    sameDirectionPct: calls.length ? round1((calls.filter((o) => Math.sign(o.stockMove30Bp!) === Math.sign(o.call.gapBp)).length / calls.length) * 100) : null,
    medianFollowedPct30: median(calls.flatMap((o) => (o.followedPct30 == null ? [] : [o.followedPct30]))),
    medianAbsCallBp: median(calls.map((o) => Math.abs(o.call.gapBp))),
    medianAbsGapAt30Bp: median(opens.flatMap((o) => (o.gapAt30Bp == null ? [] : [Math.abs(o.gapAt30Bp)]))),
  };
}

/** Fewer past opens than this and a median says nothing: only the counts are given. */
const SIMILAR_MIN = 3;

export interface SimilarOpens {
  /** The gaps counted as similar, in bp: the same side as the gap now, from half to twice its size. */
  fromBp: number;
  toBp: number;
  opens: number;
  /** Of those, how many times the stock had moved the pool's way 30 minutes after the open. */
  movedSameWay: number;
  /** The stock's median move by then, signed; null under SIMILAR_MIN opens. */
  medianStockMove30Bp: number | null;
}

/** The past opens whose gap before the open was like `gapBp` (against the same 4 pm close, so only while the market is
 *  fully shut), or null when the gap is too small to say anything. The same opens as summarizeOpenGaps counts: not thin,
 *  with a price 30 minutes in. */
export function similarOpens(opens: OpenGap[], gapBp: number): SimilarOpens | null {
  if (!Number.isFinite(gapBp) || Math.abs(gapBp) < CALL_MIN_BP) return null;
  const [fromBp, toBp] = [round1(gapBp / 2), round1(gapBp * 2)].sort((a, b) => a - b);
  const moves = opens.flatMap((o) => (o.call.gapBp >= fromBp && o.call.gapBp <= toBp && Math.abs(o.call.gapBp) >= CALL_MIN_BP && o.stockMove30Bp != null && o.call.thinPool !== true ? [o.stockMove30Bp] : []));
  return {
    fromBp,
    toBp,
    opens: moves.length,
    movedSameWay: moves.filter((m) => Math.sign(m) === Math.sign(gapBp)).length,
    medianStockMove30Bp: moves.length < SIMILAR_MIN ? null : median(moves),
  };
}

export type BreakSummaries = Record<'all' | BreakKind, OpenGapSummary>;

/** The summary over every open, and for each kind of break apart. */
export function openGapSummaries(opens: OpenGap[]): BreakSummaries {
  return {
    all: summarizeOpenGaps(opens),
    overnight: summarizeOpenGaps(opens.filter((o) => o.after === 'overnight')),
    weekend: summarizeOpenGaps(opens.filter((o) => o.after === 'weekend')),
    holiday: summarizeOpenGaps(opens.filter((o) => o.after === 'holiday')),
  };
}
