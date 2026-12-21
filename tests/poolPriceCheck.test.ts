import { describe, expect, it } from 'vitest';
import { classifyPool, poolPriceMismatch } from '../lib/stocks/discovery';
import { STOCKS } from '../lib/stocks/tokens';

// A pool's depth is valued at its own price, so a pool set to a nonsense price reads as deep (HTZc, 2026-12-21:
// $21.3M a share against $0.99, $1.23M of "depth" and about $1 of USDC).
describe('poolPriceMismatch', () => {
  it('flags HTZc', () => expect(poolPriceMismatch(21_327_059, 0.99)).toBe(true));
  it('passes a pool within a weekend gap of the stock', () => {
    expect(poolPriceMismatch(187.4, 180)).toBe(false);
    expect(poolPriceMismatch(150, 180)).toBe(false);
  });
  it('flags more than double or under half, and unreadable prices', () => {
    expect(poolPriceMismatch(361, 180)).toBe(true);
    expect(poolPriceMismatch(89, 180)).toBe(true);
    expect(poolPriceMismatch(0, 180)).toBe(true);
    expect(poolPriceMismatch(Number.NaN, 180)).toBe(true);
    expect(poolPriceMismatch(Infinity, 180)).toBe(true);
  });
});

describe('classifyPool', () => {
  it('HTZc: $1 of USDC in $1.23M is not real depth, whatever the price', () => {
    expect(classifyPool({ poolUsd: 21_327_059, stockUsd: 0.99, usdcUsd: 1, totalUsd: 1_232_589 }).kind).toBe('thinUsdc');
    expect(classifyPool({ poolUsd: 21_327_059, stockUsd: null, usdcUsd: 1, totalUsd: 1_232_589 }).kind).toBe('thinUsdc');
  });
  it('passes MSTRc, the lowest real USDC share on 2026-12-21 (18.5%)', () => {
    expect(classifyPool({ poolUsd: 150, stockUsd: 151, usdcUsd: 56_341, totalUsd: 303_978 }).kind).toBe('ok');
  });
  it('a price far off with a real USDC side is a mismatch, not fake depth (it may be the wrong ticker)', () => {
    expect(classifyPool({ poolUsd: 45, stockUsd: 300, usdcUsd: 120_000, totalUsd: 260_000 }).kind).toBe('mismatch');
  });
  it('no stock price with a real USDC side is unknown', () => {
    expect(classifyPool({ poolUsd: 45, stockUsd: null, usdcUsd: 120_000, totalUsd: 260_000 }).kind).toBe('unknown');
  });
  it('an empty or unreadable pool is thin', () => {
    expect(classifyPool({ poolUsd: 45, stockUsd: 45, usdcUsd: 0, totalUsd: 0 }).kind).toBe('thinUsdc');
    expect(classifyPool({ poolUsd: 45, stockUsd: 45, usdcUsd: Number.NaN, totalUsd: 100 }).kind).toBe('thinUsdc');
  });
});

// The price maths (priceFromSqrtX96) and the swap checks assume USDC is token0; discovery skips any pool that isn't.
describe('tracked pools', () => {
  it('every tracked pool lists USDC first', () => {
    expect(STOCKS.filter((s) => s.pool.token0 !== 'USDC').map((s) => s.symbol)).toEqual([]);
  });
});
