// What Claude is told about the market and the dropped stocks (2026-12-21: live, it called after-hours "open" and counted
// the 12 examples of dropped stocks instead of all 28).
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { briefFacts, marketNow, numbersAllowed, percentsAllowed, planFacts, saysOpenWrongly } from '../lib/agent/explain';
import type { Brief } from '../lib/agent/brief';
import { screen, type Plan, type PlanInput } from '../lib/agent/plan';
import type { TapeRow } from '../lib/market/tape';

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
  it('never carry the figure of the limit on paying more, whatever the stocks', () => {
    // The real reasons, from the plan's own checks: below, above and over the limit, in one plan.
    const row = (symbol: string, onchainMidUsd: number) => ({ symbol, cashTicker: symbol.slice(0, -1), name: symbol, onchainMidUsd, closeUsd: 100, cashLastUsd: 100, basisBp: 0, depthUsd: 5e6, multiplier: 1, cashStale: false }) as unknown as TapeRow;
    const session = { state: 'closed-weekend', label: 'Closed' };
    const input = { symbols: ['NVDAc', 'AAPLc', 'METAc'], budgetUsd: 300, maxPremiumBp: 50, maxCostBp: 30, earningsDays: 0 } as unknown as PlanInput;
    const legs = screen(input, { rows: [row('NVDAc', 99.271), row('AAPLc', 100.1), row('METAc', 100.8)], session } as never);
    expect(legs.map((l) => l.reasons[0]).join(' ')).toMatch(/Your 0\.50%.*inside your 0\.50%.*more than the 0\.50%/);
    const f = planFacts({ legs, plannedUsd: 0, session } as unknown as Plan, input);
    expect(f.stocks.map((s) => s.verdictBecause ?? s.sideFacts[0])).toEqual([
      'The token trades 0.73% (72.9 bp) below the cash close.',
      'The token trades 0.10% (10.0 bp) above the cash close, inside your limit.',
      'The token trades 0.80% (80.0 bp) above the cash close, more than you allowed.',
    ]);
    expect(JSON.stringify(f)).not.toMatch(/0\.50?%|\b50\b/);
    // Nor can a reply give it, from the person's note, however it is written; the plan's own figures stay fine.
    for (const t of ['0.50%', '0.5 percent', '50 bp', '50 basis points', '0.50-percent', '0.50 percentage points', 'half a percent', 'half of one percent', 'fifty basis points', '0,50%', '1%', '3%', '300 bp', '0%', '0.33%'])
      expect(percentsAllowed(`NVDAc is inside your ${t} limit.`, f), t).toBe(false);
    for (const t of ['about 0.73% (72.9 basis points) below', 'about 0.7% below', '73 bp below', '0.10% above, or 10 bp', '0.8% above', '$50 of $300 in 3 stocks, 50 days away', 'one stock'])
      expect(percentsAllowed(t, f), t).toBe(true);
    // A basket's reply that names it anyway is refused, also when a stock was left out for it.
    const b = briefFacts({ ...brief, dropped: [{ symbol: 'METAc', why: legs[2].reasons[0] }] } as Brief);
    expect(numbersAllowed('NVDAc is below the close, inside your 0.50% limit.', b)).toBe(false);
    expect(percentsAllowed('NVDAc is inside your 2% limit.', briefFacts({ ...brief, input: { ...brief.input, minStocks: 2 } } as Brief))).toBe(false);
    expect(numbersAllowed('METAc trades 0.80% above the close, more than you allowed.', b)).toBe(true);
  });
  it('a figure rounded the normal way is one of the facts', () => {
    // Every tenth of a bp up to 3%, as the plan gives it, rounded half up to two decimals and to whole bp.
    for (let t = 1; t <= 3000; t++) {
      const facts = { fillCostBp: t / 10 };
      const pct = (Math.floor((t + 5) / 10) / 100).toFixed(2);
      if (pct !== '0.00') expect(percentsAllowed(`It costs ${pct}% to trade.`, facts), `${t / 10} bp as ${pct}%`).toBe(true);
      if (t >= 10) expect(percentsAllowed(`It costs ${Math.floor((t + 5) / 10)} bp to trade.`, facts), `${t / 10} bp`).toBe(true);
    }
    const f = { fillCostBp: 14.5 };
    for (const ok of ['0.145%', '0.14%', '0.15%', '0.1%']) expect(percentsAllowed(`It costs ${ok}.`, f), ok).toBe(true);
    for (const no of ['0.13%', '0.16%', '0.2%', '0%', '1%', '0.146%']) expect(percentsAllowed(`It costs ${no}.`, f), no).toBe(false);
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
