// The free trade check (/api/v1/trade-check, MCP check_trade; 2026-12-17): the paid trade route's checks before KyberSwap,
// for free. A refusal is an answer (200, pass false, tradeStatus = what the paid route would answer); it never asks
// KyberSwap for a route, builds or signs anything.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';


const fx = vi.hoisted(() => ({ nanFill: false, tapeHangs: false, mult: BigInt(10) ** BigInt(18), verdict: 'buy' as 'buy' | 'wait', legUsd: 100, balance: BigInt(10) ** BigInt(30), eth: BigInt(10) ** BigInt(18), poolFails: false, poolCostBp: 5, depthUsd: 2_000_000, kyberCalls: 0, reads: 0 }));

vi.mock('server-only', () => ({}));
const limitNames = vi.hoisted(() => [] as string[]);
vi.mock('../lib/server/readGuard', () => ({ limitRead: (_r: Request, name: string) => (limitNames.push(name), null) }));
vi.mock('../lib/market/depth', () => ({ getLiquidityDistribution: async () => ({}) }));
vi.mock('../lib/market/tape', () => ({ getTape: () => (fx.tapeHangs ? new Promise(() => {}) : Promise.resolve({ rows: [{ symbol: 'NVDAc', cashLastUsd: 99.9, cashPriceType: 'after-hours', cashStale: false }], session: { state: 'after-hours' } })) }));
vi.mock('../lib/market/swapSim', () => ({
  simulateBuy: (_s: unknown, _d: unknown, _st: unknown, usdcIn: number) => ({ sharesOut: (usdcIn / 100) * (1 - fx.poolCostBp / 10_000), exhaustedWindow: false }),
  simulateSell: (_s: unknown, _d: unknown, _st: unknown, sharesIn: number) => ({ usdcOut: fx.nanFill ? NaN : sharesIn * 100 * (1 - fx.poolCostBp / 10_000), exhaustedWindow: false }),
}));
vi.mock('../lib/agent/runPlan', () => ({
  checkPlan: async () => ({
    legs: [fx.verdict === 'buy' ? { symbol: 'NVDAc', verdict: 'buy', usd: fx.legUsd, costBp: 5, gapBp: 3, reasons: ['ok'] } : { symbol: 'NVDAc', verdict: 'wait', gapBp: 120, decidedBy: 'The token trades 1.2% over the real stock.', reasons: ['x'] }],
  }),
}));
vi.mock('../lib/swap/swapBuild', () => ({ buildSwap: async () => { fx.kyberCalls++; throw new Error('the free check must never ask KyberSwap'); } }));
vi.mock('../lib/market/quote', () => ({
  MULTIPLIER_ONE: 10 ** 18,
  midPriceUsd: () => 100,
  poolDepth: () => ({ totalUsd: fx.depthUsd, usdcUsd: fx.depthUsd / 2, stockShares: fx.depthUsd / 200 }),
  readPoolState: async () => {
    if (fx.poolFails) throw new Error('rpc down');
    return { multiplier: fx.mult };
  },
  getClient: () => ({
    readContract: async () => (fx.reads++, fx.balance),
    getBalance: async () => fx.eth,
    getCode: async () => undefined,
    getGasPrice: async () => BigInt(10_000_000),
    simulateCalls: async () => { throw new Error('the free check must never simulate a transaction'); },
  }),
}));

import { GET } from '../app/api/v1/trade-check/route';
const call = async (q: string) => GET(new NextRequest(`https://afterbook.app/api/v1/trade-check?${q}`));

beforeEach(() => Object.assign(fx, { nanFill: false, tapeHangs: false, mult: BigInt(10) ** BigInt(18), verdict: 'buy', legUsd: 100, balance: BigInt(10) ** BigInt(30), eth: BigInt(10) ** BigInt(18), poolFails: false, poolCostBp: 5, depthUsd: 2_000_000, kyberCalls: 0, reads: 0 }));

describe('GET /api/v1/trade-check', () => {
  it('a buy that passes: the plan sized it, the pool estimate and prices, no wallet read, no KyberSwap', async () => {
    const res = await call('symbol=NVDAc&side=buy&usdcIn=250');
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b).toMatchObject({ pass: true, refusedBecause: null, tradeStatus: 200, symbol: 'NVDAc', side: 'buy', usdcIn: 100, amountIn: '100000000', walletChecked: false });
    expect(b.plan.verdict).toBe('buy');
    expect(b.estimate.costBp).toBeCloseTo(5, 1);
    expect(b.estimate.prices).toMatchObject({ unit: 'USD per share of the real stock', referencePriceUsd: 99.9, referenceType: 'after-hours', poolMidPriceUsd: 100 });
    expect(b.estimate.prices.priceImpactBp).toBeCloseTo(5, 1);
    expect(b.notChecked.length).toBeGreaterThan(0);
    expect(fx.reads).toBe(0);
    expect(fx.kyberCalls).toBe(0);
    // The same bucket name as MCP check_trade, so the two share one per-caller limit.
    expect(limitNames.at(-1)).toBe('trade-check');
  });
  it('a plan that says wait is an answer: pass false, the paid route would answer 422', async () => {
    fx.verdict = 'wait';
    const b = await (await call('symbol=NVDAc&side=buy&usdcIn=250')).json();
    expect(b).toMatchObject({ pass: false, tradeStatus: 422, estimate: null });
    expect(b.refusedBecause).toContain('wait');
    expect(b.plan.verdict).toBe('wait');
  });
  it('with account, the wallet checks run: too little USDC is a refusal with its reason', async () => {
    fx.balance = BigInt(0);
    const b = await (await call('symbol=NVDAc&side=buy&usdcIn=250&account=0x00000000000000000000000000000000000000a1')).json();
    expect(b).toMatchObject({ pass: false, tradeStatus: 422, walletChecked: true });
    expect(b.refusedBecause).toContain('needs the buy');
  });
  it("a sell over 10% of the pool and a fill over maxCostBp are refused like the paid route's", async () => {
    fx.depthUsd = 1_000;
    let b = await (await call('symbol=NVDAc&side=sell&tokensIn=5')).json();
    expect(b).toMatchObject({ pass: false, tradeStatus: 422 });
    expect(b.refusedBecause).toContain('10%');
    fx.depthUsd = 2_000_000;
    fx.poolCostBp = 80;
    b = await (await call('symbol=NVDAc&side=sell&tokensIn=5&maxCostBp=20')).json();
    expect(b.refusedBecause).toContain('over your 20 bp limit');
  });
  it('a bad call is a 400; an unknown parameter or notUsPerson (nothing here is signed) too', async () => {
    expect((await call('symbol=NOPE&side=buy&usdcIn=50')).status).toBe(400);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=50&notUsPerson=true')).status).toBe(400);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=50&account=0x123')).status).toBe(400);
    expect((await call('symbol=NVDAc&side=hold')).status).toBe(400);
  });
  it('a plan refusal names the stock as listed, whatever case was asked', async () => {
    fx.verdict = 'wait';
    expect((await (await call('symbol=nvdac&side=buy&usdcIn=250')).json()).symbol).toBe('NVDAc');
  });
  it('a simulated fill that is not a number is a refusal (like the old Infinity), not a crash', async () => {
    fx.nanFill = true;
    const res = await call('symbol=NVDAc&side=sell&tokensIn=1');
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b).toMatchObject({ pass: false, tradeStatus: 422 });
    expect(b.refusedBecause).toContain('more than NVDAc');
  });
  it('a pool that cannot be read is a 503, not a refusal of the trade', async () => {
    fx.poolFails = true;
    const res = await call('symbol=NVDAc&side=buy&usdcIn=250');
    expect(res.status).toBe(503);
    expect((await res.json()).pass).toBeUndefined();
  });
});

describe('pricesFor', () => {
  it('a tape that does not answer in time leaves the reference empty and still gives the pool prices', async () => {
    fx.tapeHangs = true;
    const { pricesFor } = await import('../lib/swap/tradePrices');
    const { STOCKS } = await import('../lib/stocks/tokens');
    const stock = STOCKS.find((x) => x.symbol === 'NVDAc')!;
    const t0 = Date.now();
    const p = await pricesFor({ stock, side: 'buy', amountIn: BigInt(100_000_000), slippageBps: 50 }, { multiplier: BigInt(10) ** BigInt(18) } as never, BigInt(99_000_000), null, 50);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(p).toMatchObject({ referencePriceUsd: null, premiumBp: null, poolMidPriceUsd: 100 });
  });
});

describe('tradePrices', () => {
  it('one unit, signed by what it costs you; a token worth 1.5 shares', async () => {
    const { tradePrices } = await import('../lib/swap/tradePrices');
    const stock = { decimals: 8 };
    // Buy: $150 for 0.999 tokens of 1.5 shares = 1.4985 shares → $100.10 a share against a $100 pool and $99.90 cash.
    const buy = tradePrices({ stock, side: 'buy', amountIn: BigInt(150_000_000), amountOut: BigInt(99_900_000), poolMidPriceUsd: 100, sharesPerToken: 1.5, reference: { priceUsd: 99.9, type: 'regular', stale: false } })!;
    expect(buy.executionPriceUsd).toBeCloseTo(100.1, 2);
    expect(buy.priceImpactBp).toBeCloseTo(10, 0);
    expect(buy.premiumBp).toBeCloseTo(20, 0);
    // Sell: 1 token (1.5 shares) for $149.70 = $99.80 a share: 2 bp under the cash price is a cost, so +; impact +20 bp.
    const sell = tradePrices({ stock, side: 'sell', amountIn: BigInt(100_000_000), amountOut: BigInt(149_700_000), minAmountOut: BigInt(148_000_000), poolMidPriceUsd: 100, sharesPerToken: 1.5, reference: { priceUsd: 99.82, type: 'after-hours', stale: false } })!;
    expect(sell.executionPriceUsd).toBeCloseTo(99.8, 2);
    expect(sell.priceImpactBp).toBeCloseTo(20, 0);
    expect(sell.premiumBp).toBeCloseTo(2, 0);
    expect(sell.worstPriceUsd).toBeCloseTo(98.667, 2);
    // A sell above the cash price is a gain: negative.
    expect(tradePrices({ stock, side: 'sell', amountIn: BigInt(100_000_000), amountOut: BigInt(150_300_000), poolMidPriceUsd: 100, sharesPerToken: 1.5, reference: { priceUsd: 100, type: 'regular', stale: false } })!.premiumBp).toBeCloseTo(-20, 0);
  });
  it('no reference: premium null; zero amounts: no prices', async () => {
    const { tradePrices } = await import('../lib/swap/tradePrices');
    const t = tradePrices({ stock: { decimals: 8 }, side: 'buy', amountIn: BigInt(1_000_000), amountOut: BigInt(1_000_000), poolMidPriceUsd: 100, sharesPerToken: 1, reference: null })!;
    expect([t.referencePriceUsd, t.premiumBp, t.referenceType]).toEqual([null, null, null]);
    expect(tradePrices({ stock: { decimals: 8 }, side: 'buy', amountIn: BigInt(1_000_000), amountOut: BigInt(0), poolMidPriceUsd: 100, sharesPerToken: 1, reference: null })).toBeNull();
  });
});
