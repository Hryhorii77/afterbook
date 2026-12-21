import { describe, expect, it } from 'vitest';
import { planReplyText } from '../lib/alerts/telegramPlan';
import { briefFacts } from '../lib/agent/explain';
import type { Brief } from '../lib/agent/brief';
import type { Plan } from '../lib/agent/plan';

const reasons = ['The token trades at the cash price.', 'No announced date found for NVDA’s next earnings report (checked 2026-12-21; one may have been announced since).'];

describe('surfaces without reasons still say the earnings date is unknown', () => {
  it('the bot’s /plan reply', () => {
    const plan = { legs: [{ symbol: 'NVDAc', verdict: 'buy', usd: 50, reasons }], budgetUsd: 50, session: { label: 'Open' } } as unknown as Plan;
    expect(planReplyText(plan, { maxPremiumBp: 50, maxCostBp: 30, earningsDays: 2 }, null, false)).toMatch(/Next earnings date not known for NVDAc/);
  });
  it('the facts Claude gets for a basket', () => {
    const brief = {
      session: { label: 'Open', state: 'open' }, input: { maxPremiumBp: 50, maxCostBp: 30, budgetUsd: 50, cashPct: 0 }, steps: [], dropped: [], cashUsd: 0,
      picks: [{ symbol: 'NVDAc', name: 'NVIDIA', usd: 50, costBp: 2, gapBp: 1 }], legs: [{ symbol: 'NVDAc', reasons }],
    } as unknown as Brief;
    expect(briefFacts(brief).picks[0].earnings).toBe(reasons[1]);
  });
});
