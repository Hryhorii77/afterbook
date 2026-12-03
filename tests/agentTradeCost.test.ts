// quoteCostBp against a pool whose token carries a multiplier (re-review of #267): a fill at exactly the pool's price per
// token costs 0 bp whatever the multiplier, and a fill 0.3% short costs 30 bp, both sides. The token's USD price here is
// worked out straight from sqrtPriceX96 (no multiplier), so a multiplier applied the wrong way round would show.
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { quoteCostBp } from '../lib/swap/agentTrade';
import { STOCKS, USDC } from '../lib/stocks/tokens';
import { PAID } from '../lib/agent/agentDirectory';
import { X402_DISCOVERY } from '../lib/server/x402Routes';
import type { PoolState } from '../lib/market/quote';

const stock = STOCKS.find((s) => s.symbol === 'NVDAc')!;
const sqrtPriceX96 = BigInt(2) ** BigInt(96) * BigInt(3); // stock raw units per USDC raw unit = 9
const tokenUsd = 1 / (9 * 10 ** (USDC.decimals - stock.decimals)); // USD per whole token, from the pool price alone

describe('quoteCostBp', () => {
  for (const mult of [1, 1.05, 0.5]) {
    const state = { sqrtPriceX96, multiplier: BigInt(Math.round(mult * 1e6)) * BigInt(10) ** BigInt(12) } as PoolState;
    const q = (side: 'buy' | 'sell', amountIn: number, amountOut: number) => ({ quote: { side, amountIn: String(Math.round(amountIn)), amountOut: String(Math.round(amountOut)) } }) as Parameters<typeof quoteCostBp>[0];
    it(`multiplier ${mult}: exact price is 0 bp, 0.3% short is 30 bp, buy and sell`, () => {
      const usd = 1000;
      const tokens = usd / tokenUsd;
      expect(quoteCostBp(q('buy', usd * 1e6, tokens * 10 ** stock.decimals), stock, state)).toBeCloseTo(0, 0);
      expect(quoteCostBp(q('buy', usd * 1e6, tokens * 0.997 * 10 ** stock.decimals), stock, state)).toBeCloseTo(30, 0);
      expect(quoteCostBp(q('sell', tokens * 10 ** stock.decimals, usd * 1e6), stock, state)).toBeCloseTo(0, 0);
      expect(quoteCostBp(q('sell', tokens * 10 ** stock.decimals, usd * 0.997 * 1e6), stock, state)).toBeCloseTo(30, 0);
    });
  }
});

describe('the paid route directory', () => {
  it('lists every paid x402 route (AGENTS.md and llms.txt are built from it)', () => {
    expect(PAID.map((r) => r.route.replace('/api/v1/x402/', '')).sort()).toEqual(Object.keys(X402_DISCOVERY).sort());
  });
});

describe("AGENTS.md's verify recipe", () => {
  it('gives the right 4-byte selectors for the router and the approval', async () => {
    const { toFunctionSelector } = await import('viem');
    const { buildAgentsMd } = await import('../lib/agent/agentsMd');
    const md = buildAgentsMd();
    const desc = '(address,address,address[],uint256[],address[],uint256[],address,uint256,uint256,uint256,bytes)';
    expect(md).toContain(`starts with ${toFunctionSelector(`swap((address,address,bytes,${desc},bytes))`)} (swap)`);
    expect(md).toContain(`or ${toFunctionSelector(`swapSimpleMode(address,${desc},bytes,bytes)`)} (swapSimpleMode)`);
    expect(md).toContain(`with ${toFunctionSelector('approve(address,uint256)')} (approve)`);
  });
});
