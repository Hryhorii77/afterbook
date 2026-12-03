// A stock split in the 5-minute price samples is not a price move (agents' feedback, 2026-12-03: SNDKc's 8-for-1 on
// 2026-11-20 made lp-range report 737% volatility).
import { describe, expect, it } from 'vitest';
import { computeAnnualizedVol, isSplitStep } from '../lib/market/volatilityMath';
import { keepsSession } from '../lib/server/x402Routes';

describe('isSplitStep', () => {
  it.each([
    [89.78 / 718.27, true], // SNDKc 8-for-1
    [2.01, true],
    [1 / 10, true], // a 1-for-10 reverse split
    [1.5, false],
    [1.04, false],
    [0.96, false],
    [2.5, false],
    [0, false],
  ])('ratio %s -> %s', (r, want) => expect(isSplitStep(r)).toBe(want));
});

describe('computeAnnualizedVol', () => {
  it('leaves a split out, so the series reads as if it had none', () => {
    const t0 = Date.UTC(2026, 10, 1);
    const plain = Array.from({ length: 200 }, (_, i) => ({ ts: t0 + i * 300_000, priceUsd: 100 * (1 + 0.002 * Math.sin(i)) }));
    const split = plain.map((s, i) => (i >= 100 ? { ...s, priceUsd: s.priceUsd / 8 } : s));
    const a = computeAnnualizedVol(plain)!;
    const b = computeAnnualizedVol(split)!;
    expect(b).toBeLessThan(a * 1.05);
    expect(b).toBeGreaterThan(a * 0.95);
  });
});

describe("history's session filter", () => {
  it('open keeps regular hours only; extended adds pre-market and after-hours; closed the rest', () => {
    expect(keepsSession('open', 'open')).toBe(true);
    expect(keepsSession('open', 'pre-market')).toBe(false);
    expect(keepsSession('extended', 'after-hours')).toBe(true);
    expect(keepsSession('extended', 'closed-weekend')).toBe(false);
    expect(keepsSession('closed', 'closed-overnight')).toBe(true);
    expect(keepsSession('closed', 'open')).toBe(false);
    expect(keepsSession('all', 'closed-holiday')).toBe(true);
  });
});
