// The plan's night check (owner, 2026-12-29): the real stock fell at night and the pool on Base hasn't followed. Chainlink's
// night price can turn a buy into a wait, and nothing else: it never allows a buy, changes an amount or reaches a sell.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ rows: [] as unknown[], tapeReads: 0 }));
vi.mock('server-only', () => ({}));
vi.mock('../lib/market/tape', () => ({
  getTape: async () => (fx.tapeReads++, { rows: fx.rows, session: { state: 'closed-overnight', label: 'Overnight', nyTime: '22:30', dateKey: '2026-12-29', nextOpenIso: '2026-12-30T14:30:00.000Z' } }),
}));
const linear = vi.hoisted(() => ({ estimate: (u: number) => ({ sharesOut: u / 100, impactBp: 5 + u / 1000 }), sizeForImpact: (bp: number) => Math.max(0, (bp - 5) * 1000) }));
vi.mock('../lib/market/lotQuote', () => ({ getBuyQuoter: async () => linear }));

import { NIGHT_HOLD, screen, sizeLegs, fallbackExplanation, summarize, type CostModel, type PlanInput } from '../lib/agent/plan';
import { buildBrief, type BriefInput } from '../lib/agent/brief';
import { planRebalance } from '../lib/agent/rebalancePlan';
import { realPriceFields } from '../lib/market/realPrice';
import { readAgentTrade } from '../lib/swap/agentTradeInput';
import { STOCKS } from '../lib/stocks/tokens';
import type { TapeResult, TapeRow } from '../lib/market/tape';

const NIGHT = new Date('2026-12-30T03:30:00Z'); // Tuesday 22:30 in New York
const SATURDAY = new Date('2026-12-26T17:00:00Z');
const CLOSE_MS = Date.parse('2026-12-29T21:00:00Z');
type Feed = { usd: number; asOfMs: number } | null;
const fresh = (usd: number): Feed => ({ usd, asOfMs: CLOSE_MS + 3_600_000 });

/** The close is $100 and the pool still $100.10, unless changed. The feed goes through the tape's own rule. */
const row = (symbol: string, feed: Feed = null, over: Partial<TapeRow> = {}, now = NIGHT): TapeRow => ({
  symbol, cashTicker: symbol.replace(/c$/, ''), name: symbol, cashLastUsd: 100, cashAsOfMs: CLOSE_MS, cashPriceType: 'regular', cashStale: false,
  closeUsd: 100, closeAsOfMs: CLOSE_MS, onchainMidUsd: 100.1, tick: 0, basisBp: 10, depthUsd: 2_000_000, depthShares: 20_000, multiplier: 1, nextEarningsDate: null,
  ...realPriceFields(feed, { usd: 100, asOfMs: CLOSE_MS }, 'closed-overnight', now), ...over,
});
const tape = (rows: TapeRow[]): Pick<TapeResult, 'rows' | 'session'> => ({ rows, session: { state: 'closed-overnight', label: 'Overnight', nyTime: '22:30', dateKey: '2026-12-29', nextOpenIso: '2026-12-30T14:30:00.000Z' } });
const input = (symbols: string[], over: Partial<PlanInput> = {}): PlanInput => ({ symbols, budgetUsd: 1000, maxPremiumBp: 50, maxCostBp: 30, earningsDays: 0, note: '', ...over });
const costs = new Map<string, CostModel | null>(STOCKS.map((s) => [s.symbol, linear]));
const plan = (rows: TapeRow[], over: Partial<PlanInput> = {}) => {
  const i = input(rows.map((r) => r.symbol), over);
  return sizeLegs(screen(i, tape(rows)), i, costs);
};

describe('the night check in the plan', () => {
  it('the stock fell 4% at night and the pool did not move: wait, though the gap from the close passes', () => {
    const [leg] = plan([row('NVDAc', fresh(96))]);
    expect(leg).toMatchObject({ verdict: 'wait', decidedBy: NIGHT_HOLD, heldAtNight: true, gapAgainst: 'close' });
    expect(leg.gapBp).toBeCloseTo(10, 5);
    expect(leg.night?.gapBp).toBeCloseTo(427, 0);
    expect(leg.usd).toBeUndefined();
  });
  it('a crash past a split’s size still waits', () => {
    expect(plan([row('NVDAc', fresh(60))])[0].verdict).toBe('wait');
  });
  it('3% is the line: at it a buy passes, over it waits', () => {
    expect(plan([row('NVDAc', fresh(100), { onchainMidUsd: 100, chainlink: fresh(100 / 1.0299) })])[0].verdict).toBe('buy');
    expect(plan([row('NVDAc', fresh(100), { onchainMidUsd: 100, chainlink: fresh(100 / 1.0301) })])[0].verdict).toBe('wait');
  });
  it('the stock rose at night: today’s result, to the cent', () => {
    const [with_] = plan([row('NVDAc', fresh(108))]);
    const [without] = plan([row('NVDAc')]);
    expect(with_).toEqual({ ...without, night: with_.night });
    expect(with_.verdict).toBe('buy');
  });
  it('it never turns a wait into a buy: a pool 2% above the close waits even level with the night price', () => {
    const [leg] = plan([row('NVDAc', fresh(102), { onchainMidUsd: 102 })]);
    expect(leg.verdict).toBe('wait');
    expect(leg.heldAtNight).toBeUndefined();
    expect(leg.decidedBy).toMatch(/more than the/);
  });
  it('no feed, a failed read or an old feed price: today’s result', () => {
    const today = plan([row('NVDAc')]);
    expect(today[0]).toMatchObject({ verdict: 'buy', usd: 1000 });
    expect(plan([row('NVDAc', { usd: 96, asOfMs: CLOSE_MS - 60_000 })])).toEqual(today);
    expect(plan([row('NVDAc', fresh(96), { cashStale: true })])[0].verdict).toBe('skip');
    expect(plan([row('NVDAc', null, { overnight: undefined, chainlink: undefined })])).toEqual(today);
  });
  it('4 am: the hold lasts until Yahoo has a pre-market trade', () => {
    vi.useFakeTimers({ now: new Date(CLOSE_MS + 60_000) }); // the trade below is a minute old, whatever day the test runs
    const at = (r: TapeRow) => screen(input(['NVDAc']), { ...tape([r]), session: { ...tape([]).session, state: 'pre-market' } })[0];
    const old = row('NVDAc', fresh(96), {}, new Date('2026-12-30T09:01:00Z'));
    expect(at(old)).toMatchObject({ verdict: 'wait', decidedBy: NIGHT_HOLD });
    expect(at({ ...old, cashPriceType: 'pre-market', cashAsOfMs: CLOSE_MS + 1, basisBp: 10 }).heldAtNight).toBeUndefined();
    expect(at(row('NVDAc')).verdict).toBe('buy');
    vi.useRealTimers();
  });
  const inState = (state: TapeResult['session']['state'], r: TapeRow) => screen(input(['NVDAc']), { ...tape([r]), session: { ...tape([]).session, state } })[0];
  it('news on Friday after the close: the buy waits all weekend, and on a holiday', () => {
    const r = row('NVDAc', fresh(96), {}, SATURDAY);
    expect(r.overnight).toBeNull();
    for (const state of ['closed-weekend', 'closed-holiday', 'closed-overnight'] as const) {
      expect(inState(state, r)).toMatchObject({ verdict: 'wait', decidedBy: NIGHT_HOLD, night: { overnight: false } });
    }
    expect(inState('after-hours', r).verdict).toBe('wait'); // no after-hours trade from Yahoo yet
  });
  it('an extended-hours trade holds a buy only once it is over 30 minutes old', () => {
    const at = (min: number) => inState('after-hours', row('NVDAc', null, { chainlink: { usd: 96, asOfMs: Date.now() }, cashPriceType: 'after-hours', cashAsOfMs: Date.now() - min * 60_000, basisBp: 10 }));
    expect(at(10).verdict).toBe('buy');
    expect(at(31).verdict).toBe('wait');
  });
  it('just after 9:30, while Yahoo still gives yesterday’s close', () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T14:30:10Z') });
    try {
      const old = row('NVDAc', fresh(96));
      const leg = inState('open', old);
      expect(leg.verdict).toBe('wait');
      expect(leg.decidedBy).toMatch(/first price of the day isn’t in yet/);
      // A live price, even one a few seconds older than the feed, is never held back.
      expect(inState('open', { ...old, cashAsOfMs: Date.now() - 5_000, chainlink: { usd: 96, asOfMs: Date.now() } }).verdict).toBe('buy');
    } finally {
      vi.useRealTimers();
    }
  });
  it('the other buys keep their size: the held stock’s share stays as cash', () => {
    const before = plan([row('NVDAc'), row('AAPLc'), row('METAc')], { budgetUsd: 900 });
    const after = plan([row('NVDAc', fresh(96)), row('AAPLc'), row('METAc')], { budgetUsd: 900 });
    expect(after.map((l) => l.verdict)).toEqual(['wait', 'buy', 'buy']);
    expect(after.slice(1)).toEqual(before.slice(1));
    const words = fallbackExplanation(summarize(after, input([]), tape([]).session));
    expect(words).toContain('NVDAc: the real stock has moved since the close');
  });
});

describe('a basket is bought as one, so it waits whole', () => {
  const NOW = 1_800_000_000_000;
  const brief: BriefInput = { theme: 'Any', exclude: [], minStocks: 2, budgetUsd: 400, cashPct: 0, maxPremiumBp: 50, maxCostBp: 30, earningsDays: 0, note: '' };
  const deep = ['NVDAc', 'AAPLc', 'METAc', 'MSFTc', 'AMZNc'];
  const steady = new Map(deep.map((s, i) => [s, { usd: 5_000_000 - i * 100_000, asOfMs: NOW, samples: 36, sinceMs: NOW - 10_800_000 }]));
  const build = (falls: string[]) => buildBrief(brief, tape(deep.map((s) => row(s, falls.includes(s) ? fresh(96) : null, { depthUsd: 9_000_000 }))), steady, costs, 0, NOW);

  it('a held pick: no basket, no replacement, nothing left as a buy', () => {
    expect(build([]).picks?.map((p) => p.symbol)).toEqual(deep.slice(0, 4));
    const b = build(['AAPLc']);
    expect(b).toMatchObject({ picks: null, basket: null, investedUsd: 0, suggestion: null });
    expect(b.shortfall).toBe(`The basket waits because of AAPL. ${NIGHT_HOLD}`);
    expect(b.legs.find((l) => l.symbol === 'AAPLc')).toMatchObject({ verdict: 'wait', decidedBy: NIGHT_HOLD });
    expect(b.legs.some((l) => l.verdict === 'buy' || l.usd != null)).toBe(false);
  });
  it('a stock that isn’t in the basket changes nothing', () => {
    expect(build(['AMZNc']).basket).toEqual(build([]).basket);
  });
  it('a rebalance run waits whole too', () => {
    const run = (falls: string[]) =>
      planRebalance(
        { targets: [{ symbol: 'NVDAc', weightPct: 60 }, { symbol: 'AAPLc', weightPct: 40 }], budgetUsd: 300, maxPremiumBp: 50, maxCostBp: 30, earningsDays: 0, balances: {} },
        tape(['NVDAc', 'AAPLc'].map((s) => row(s, falls.includes(s) ? fresh(96) : null))), (s) => STOCKS.find((x) => x.symbol === s), costs, 0, NOW,
      );
    expect(run([]).picks).toHaveLength(2);
    const held = run(['NVDAc']);
    expect(held).toMatchObject({ picks: null, basket: null, investedUsd: 0 });
    expect(held.shortfall).toContain(NIGHT_HOLD);
    expect(held.legs.map((l) => l.verdict)).toEqual(['wait', 'skip']);
  });
});

describe('the agent trade route’s reading of a trade', () => {
  beforeEach(() => Object.assign(fx, { rows: [row('NVDAc', fresh(96))], tapeReads: 0 }));
  const ask = (q: Record<string, string>) => readAgentTrade((k) => q[k]);
  it('a buy is refused with the reason, and says what the gap is measured from', async () => {
    const r = await ask({ symbol: 'NVDAc', side: 'buy', usdcIn: '100' });
    expect(r).toMatchObject({ ok: false, status: 422, plan: { verdict: 'wait', gapAgainst: 'close', night: { source: 'chainlink', priceUsd: 96 } } });
    expect(!r.ok && r.error).toContain(NIGHT_HOLD);
  });
  it('without a night price the same buy passes at the same amount', async () => {
    fx.rows = [row('NVDAc')];
    expect(await ask({ symbol: 'NVDAc', side: 'buy', usdcIn: '100' })).toMatchObject({ ok: true, req: { amountIn: BigInt(100_000_000) }, plan: { night: null } });
  });
  it('selling at night never looks at it', async () => {
    expect(await ask({ symbol: 'NVDAc', side: 'sell', tokensIn: '1' })).toMatchObject({ ok: true, plan: null });
    expect(fx.tapeReads).toBe(0);
  });
});
