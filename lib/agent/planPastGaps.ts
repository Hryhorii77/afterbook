// What each stock in a paid plan did at its past opens (2026-12-22), beside the plan and never part of it: it is added after
// the plan is finished and saved, so it can't reach a verdict, a size, Claude's explanation or the plan link. From the daily
// open-gaps key (lib/market/openGapsStore.ts). Past behaviour, never a forecast.
import { similarOpens, type OpenGapSummary, type SimilarOpens } from '../market/openGaps';
import type { SavedOpenGaps } from '../market/openGapsStore';
import { TAPE_MAIN_DEPTH_USD } from '../market/liquidity';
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
