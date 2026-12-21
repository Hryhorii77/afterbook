import { describe, expect, it } from 'vitest';
import { poolPriceMismatch } from '../lib/stocks/discovery';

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
