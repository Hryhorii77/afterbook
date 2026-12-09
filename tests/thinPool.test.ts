import { describe, expect, it } from 'vitest';
import { isThinPool, isLiquid } from '../lib/market/liquidity';
import { toPublicTape } from '../lib/market/publicTape';

describe('isThinPool', () => {
  it('is thin under $250k or when depth is unread', () => {
    expect(isThinPool({ depthUsd: null })).toBe(true);
    expect(isThinPool({ depthUsd: 249_999, usdcDepthUsd: 100_000 })).toBe(true);
    expect(isThinPool({ depthUsd: 250_000, usdcDepthUsd: 100_000 })).toBe(false);
  });

  it('is thin when one-sided: deep on paper, almost no USDC', () => {
    expect(isThinPool({ depthUsd: 2_000_000, usdcDepthUsd: 0.27 })).toBe(true);
    expect(isThinPool({ depthUsd: 2_000_000, usdcDepthUsd: 1_000 })).toBe(false);
    // isLiquid is unchanged (Basis Tilt's line): this is display and alerts only.
    expect(isLiquid({ depthUsd: 2_000_000 })).toBe(true);
  });

  it('a row without the USDC side is judged by depth alone', () => {
    expect(isThinPool({ depthUsd: 500_000 })).toBe(false);
  });

  it('the public tape flags a one-sided pool', () => {
    const tape = {
      rows: [{ symbol: 'NIOc', cashLastUsd: 5, onchainMidUsd: 9, basisBp: 8000, depthUsd: 300_000, usdcDepthUsd: 0.27 }],
      fetchedAt: 1,
      session: { state: 'open', label: 'Open', nyTime: '10:00' },
    } as unknown as Parameters<typeof toPublicTape>[0];
    expect(toPublicTape(tape).rows[0].thinPool).toBe(true);
  });
});
