// What each stock in a plan did at its past opens (2026-12-22), beside the plan and never part of it: it is worked out after
// the plan is finished, so it can't reach a verdict, a size, what Claude is given or what a plan link saves. planGapNotes
// (2026-12-26) says the part a person needs in words, at the end of the paid answer's explanation and, written fresh on
// each view, on every plan link's page (paid, MCP and Telegram plans and baskets). From the daily
// open-gaps key (lib/market/openGapsStore.ts). Past behaviour, never a forecast.
import { bpPct } from '../format';
import { CALL_MIN_BP, similarOpens, type OpenGapSummary, type SimilarOpens } from '../market/openGaps';
import type { SavedOpenGaps } from '../market/openGapsStore';
import { TAPE_MAIN_DEPTH_USD } from '../market/liquidity';
import { gapFromRef, type SavedGapAlerts } from '../market/gapAlerts';
import type { TapeRow } from '../market/tape';
import { NO_FRESH_PRICE, type Plan, type PlanLeg } from './plan';

export const PLAN_PAST_GAPS_NOTE =
  'How each stock behaved at its opens over the last 30 days, not a forecast or advice; it changed nothing in the plan. allOpens is every open. similar counts only the opens whose gap just before was on the same side as gapBp now and between half and twice its size; it is null unless the US market is fully shut, because only then are both measured from the last 4 pm close (so a move the stock itself made after hours is part of both), and null when the price is not fresh or the pool holds under $250k. It is a handful of opens: read the counts, not a rate.';

export interface PlanPastGaps {
  computedAt: number;
  note: string;
  stocks: Record<string, { allOpens: OpenGapSummary; similar: SimilarOpens | null } | null>;
}

/** The gap now, held to what the past opens are held to: a fresh price and a pool that isn't thin. A skipped leg keeps the
 *  gapBp it was skipped for (review of #316). */
const usableGap = (l: PlanLeg) => (l.gapBp != null && l.decidedBy !== NO_FRESH_PRICE && (l.depthUsd ?? 0) >= TAPE_MAIN_DEPTH_USD ? l.gapBp : null);

/** `p`, or null if it takes longer than `ms`: the plan is paid for and whole without this, so slow Redis never holds it up. */
export async function orNullAfter<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.catch(() => null), new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)))]).finally(() => clearTimeout(timer));
}

/** Null when the day's data isn't there: the plan is still whole without it. A stock with no opens yet is null. */
export function planPastGaps(plan: Pick<Plan, 'legs' | 'session'>, saved: SavedOpenGaps | null): PlanPastGaps | null {
  if (!saved) return null;
  const shut = plan.session.state.startsWith('closed');
  return {
    computedAt: saved.at,
    note: PLAN_PAST_GAPS_NOTE,
    stocks: Object.fromEntries(
      plan.legs.map((l) => {
        const s = saved.stocks[l.symbol];
        const gap = shut ? usableGap(l) : null;
        return [l.symbol, s ? { allOpens: s.summary.all, similar: gap != null ? similarOpens(s.opens, gap) : null } : null];
      }),
    ),
  };
}

/** A few sentences about a plan's buys while the US market is fully shut (none otherwise), for the end of the paid plan's
 *  explanation and above the buy on a plan link's page: agents pass on the explanation and drop pastGaps, so a person saw "buy, 1.2% below the close" and neither that the
 *  stock itself had already moved after hours nor how the last such gaps ended (the owner's test call, 2026-12-26). Written
 *  by code after the plan is finished and saved, from its own gaps: no verdict, no size, nothing for Claude. A stock
 *  without a price from this shut, or with under three similar opens, is named as such, never guessed; one not named had
 *  the same gap (within 10 bp) against both prices, or a gap under 10 bp, too small to look for similar ones. */
export function planGapNotes(plan: Pick<Plan, 'legs' | 'session'>, past: PlanPastGaps | null, alerts: Pick<SavedGapAlerts, 'refs'> | null, rows: Pick<TapeRow, 'symbol' | 'multiplier' | 'multiplierRead'>[] | null): string[] {
  if (!plan.session.state.startsWith('closed')) return [];
  const buys = plan.legs.flatMap((l) => {
    const gap = l.verdict === 'buy' ? usableGap(l) : null;
    return gap == null ? [] : [{ symbol: l.symbol, gap, priceUsd: l.priceUsd }];
  });

  if (!buys.length) return [];

  // A buy left out reads as "checked, no difference", so one that couldn't be compared is named (review of #328).
  const moved: string[] = [];
  const unread: string[] = [];
  for (const { symbol, gap, priceUsd } of buys) {
    const row = rows?.find((r) => r.symbol === symbol);
    // The plan's own price, so both gaps are of the same moment.
    const now = row && alerts ? gapFromRef({ symbol, onchainMidUsd: priceUsd, multiplier: row.multiplier, multiplierRead: row.multiplierRead }, alerts.refs, plan.session.nextOpenIso) : null;
    // Also with a tiny gap to the close: the stock may have moved after it and the token not.
    if (now == null) unread.push(symbol);
    else if (Math.abs(now - gap) >= CALL_MIN_BP) moved.push(`${symbol} ${bpPct(now)}, not ${bpPct(gap)}`);
  }
  const similar: string[] = [];
  const few: string[] = [];
  const noHistory: string[] = [];
  for (const { symbol, gap } of buys) {
    const s = past?.stocks[symbol]?.similar;
    if (s && s.medianStockMove30Bp != null) similar.push(`${symbol} ${gap < 0 ? 'lower' : 'higher'} ${s.movedSameWay} of ${s.opens} times (median move ${bpPct(s.medianStockMove30Bp)})`);
    // Too few is said only when they were counted: a stock missing from the daily key may be new, or its history unread that day.
    else if (Math.abs(gap) >= CALL_MIN_BP) (s ? few : noHistory).push(symbol);
  }

  const parts: string[] = [];
  if (moved.length) parts.push(`The plan’s gaps are against the last regular close, and the real stock has traded since. Against its last after-hours price: ${moved.join('; ')}.`);
  // No answer at all (a failed or slow read, or nothing saved yet) must not read as "this stock has no such price" (review of #329).
  const why = alerts && rows ? 'there is none to use' : 'those prices weren’t available this time';
  if (unread.length) parts.push(`${moved.length ? 'Not compared' : 'The plan’s gaps are against the last regular close. Not compared with an after-hours price'}, because ${why}: ${unread.join(', ')}; the real stock may have moved after the close, which ${unread.length > 1 ? 'those gaps don’t' : 'that gap doesn’t'} show.`);
  if (similar.length) parts.push(`After similar gaps in the last 30 days, where the real stock was 30 minutes into the next session, against its close before: ${similar.join('; ')}. A handful of opens, not a forecast.`);
  if (few.length) parts.push(`Fewer than three opens after a similar gap in the last 30 days, too few to say anything: ${few.join(', ')}.`);
  if (noHistory.length) parts.push(`No past opens to compare with this time: ${noHistory.join(', ')}.`);
  return parts;
}
