// What Claude is told about the market and the dropped stocks (2026-12-21: live, it called after-hours "open" and counted
// the 12 examples of dropped stocks instead of all 28).
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { briefFacts, marketNow, numbersAllowed, planFacts, saysOpenWrongly } from '../lib/agent/explain';
import type { Brief } from '../lib/agent/brief';
import { PREMIUM_ONLY, type Plan, type PlanInput } from '../lib/agent/plan';

const syms = (n: number) => Array.from({ length: n }, (_, i) => `S${i}c`);
const brief = {
  session: { label: 'After-hours', state: 'after-hours' }, input: { maxPremiumBp: 50, maxCostBp: 30, budgetUsd: 100, cashPct: 0 }, picks: null, legs: [], cashUsd: 100,
  steps: [{ label: 'all', symbols: syms(39) }, { label: 'deep', symbols: syms(11) }, { label: 'limits', symbols: syms(11) }, { label: 'deepest', symbols: syms(4) }],
  dropped: syms(35).map((symbol) => ({ symbol, why: 'Its pool is thin.' })),
} as unknown as Brief;

describe('the facts', () => {
  it('say the state in words: only the regular session is open', () => {
    expect(marketNow('open')).toMatch(/is open for regular trading/);
    for (const s of ['pre-market', 'after-hours', 'closed-overnight', 'closed-weekend', 'closed-holiday']) expect(marketNow(s), s).toMatch(/not open|closed/);
    // Closed: the page's gap is against the regular close (todayReference), never the after-hours price.
    expect(marketNow('closed-overnight')).toMatch(/last regular close/);
    const plan = { legs: [], plannedUsd: 0, session: { state: 'after-hours', label: 'After-hours' } } as unknown as Plan;
    expect(planFacts(plan, {} as PlanInput).marketNow).toMatch(/after-hours, not open/);
  });
  it('leave out the limit on paying more, except where a stock is above its price', () => {
    const leg = (reason: string, decidedBy?: string) => ({ symbol: 'NVDAc', verdict: 'buy', gapAgainst: 'close', reasons: [reason, 'A $100 buy would cost about 0.02%.'], decidedBy });
    const facts = (l: object) => planFacts({ legs: [l], plannedUsd: 0, session: { state: 'closed-weekend', label: 'Closed' } } as unknown as Plan, { budgetUsd: 100, maxPremiumBp: 50, maxCostBp: 30 } as PlanInput);
    const below = facts(leg(`The token trades 0.73% (72.9 bp) below the cash close. Your 0.50% (50.0 bp) ${PREMIUM_ONLY} close.`));
    expect(below.stocks[0].sideFacts).toEqual(['The token trades 0.73% (72.9 bp) below the cash close.', 'A $100 buy would cost about 0.02%.']);
    expect(JSON.stringify(below)).not.toMatch(/0\.50?%|50/);
    const above = 'The token trades 0.10% (10.0 bp) above the cash close, inside your 0.50% (50.0 bp) limit.';
    expect(facts(leg(above)).stocks[0].sideFacts[0]).toBe(above);
    const over = 'The token trades 0.80% (80.0 bp) above the cash close, more than the 0.50% (50.0 bp) you set.';
    expect(facts({ ...leg(over, over), verdict: 'wait' }).stocks[0].verdictBecause).toBe(over);
    // A basket's reply that names it anyway is refused, unless a stock was left out for it.
    const says = 'NVDAc is below the close, inside your 0.50% limit.';
    expect(numbersAllowed(says, briefFacts(brief))).toBe(false);
    expect(numbersAllowed(says, briefFacts({ ...brief, dropped: [{ symbol: 'S1c', why: over }] } as Brief))).toBe(true);
  });
  it('count what each step left out, and all the dropped stocks', () => {
    const f = briefFacts(brief);
    expect(f.steps.map((s) => s.leftOut)).toEqual([0, 28, 0, 7]);
    expect(f.droppedTotal).toBe(35);
    expect(f.droppedExamples).toHaveLength(12);
    expect(numbersAllowed('28 stocks were left out for thin pools.', f)).toBe(true);
    // The real count of examples is no longer something to report: 12 isn't in the facts.
    expect(numbersAllowed('12 stocks were left out for thin pools.', f)).toBe(false);
  });
});

describe('saysOpenWrongly', () => {
  it('catches the claim outside regular hours only', () => {
    for (const t of ['The US market is open, so these gaps are live.', 'The market is currently open.', 'While the US market is open, gaps are live.', 'US markets are open.', 'The market remains open.', 'The U.S. market’s still open.', 'If you buy now, the market is open.']) {
      expect(saysOpenWrongly(t, 'after-hours'), t).toBe(true);
      expect(saysOpenWrongly(t, 'open'), t).toBe(false);
    }
    for (const t of ['The US market is not open yet.', 'Gaps can change when the US market is open again.', 'Wait until the market is open.', 'It is after-hours, so gaps can change at the next open.', 'The market is closed.', 'The gaps can change at the US market’s open.', "They can change by the market's open.", 'The next time the US market is open, gaps can change.', 'Gaps can change when the regular US market is open.', 'Check whether the U.S. market is open.', 'Prices move once US markets are open.'])
      expect(saysOpenWrongly(t, 'after-hours'), t).toBe(false);
  });
});
