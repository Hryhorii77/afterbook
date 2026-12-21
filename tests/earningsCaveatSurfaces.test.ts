import { describe, expect, it } from 'vitest';
import { planReplyText } from '../lib/alerts/telegramPlan';
import { briefFacts, numbersAllowed } from '../lib/agent/explain';
import type { Brief } from '../lib/agent/brief';
import type { Plan } from '../lib/agent/plan';

const reasons = ['The token trades at the cash price.', 'No announced date found for NVDA’s next earnings report (checked 2026-12-21; one may have been announced since).'];

describe('surfaces without reasons still say the earnings date is unknown', () => {
  it('the bot’s /plan reply', () => {
    const plan = { legs: [{ symbol: 'NVDAc', verdict: 'buy', usd: 50, reasons }], budgetUsd: 50, session: { label: 'Open' } } as unknown as Plan;
    expect(planReplyText(plan, { maxPremiumBp: 50, maxCostBp: 30, earningsDays: 2 }, null, false)).toMatch(/No announced earnings date found for NVDAc \(checked 2026-12-21\)/);
  });
  it('the facts Claude gets for a basket', () => {
    const brief = {
      session: { label: 'Open', state: 'open' }, input: { maxPremiumBp: 50, maxCostBp: 30, budgetUsd: 50, cashPct: 0 }, steps: [], dropped: [], cashUsd: 0,
      picks: [{ symbol: 'NVDAc', name: 'NVIDIA', usd: 50, costBp: 2, gapBp: 1 }], legs: [{ symbol: 'NVDAc', reasons }],
    } as unknown as Brief;
    expect(briefFacts(brief).picks[0].earnings).toBe(reasons[1]);
  });
  it('a date in the facts may be repeated as a date, never as an amount', () => {
    const facts = { picks: [{ usd: 50, earnings: reasons[1] }] };
    for (const ok of ['checked 2026-12-21.', 'We checked on December 21, 2026.', 'We checked on Dec 21.', 'We checked on 21 December 2026, for $50.']) expect(numbersAllowed(ok, facts), ok).toBe(true);
    for (const bad of ['About $21 stays as cash.', 'A 12% gap.', 'It costs $2,026.', '21 percent', 'December 21% gap', 'Dec 21 percent', 'It reports on 2027-01-28.', 'It reports on December 22.', '2026 of them'])
      expect(numbersAllowed(bad, facts), bad).toBe(false);
  });
});
