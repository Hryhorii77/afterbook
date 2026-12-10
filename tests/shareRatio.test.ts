import { describe, expect, it } from 'vitest';
import { ratioText, sharesText, shownRatio } from '../app/components/swap/useShareRatio';

// The swap panel's shares-per-token line (2026-12-10): a real SNDKc buy of $442 got 0.6048 SNDKc next to a $91.36 price,
// which looked wrong until read as 4.84 shares at 8 shares per token.
const ONE = BigInt(10) ** BigInt(18);

describe('shares per token', () => {
  it('shows a split, not dividend drift', () => {
    expect(shownRatio(ONE * BigInt(8))).toBe(8);
    expect(shownRatio(ONE)).toBeNull();
    expect(shownRatio((ONE * BigInt(10005)) / BigInt(10000))).toBeNull(); // 1.0005, reinvested dividends
    expect(shownRatio(BigInt(0))).toBeNull();
  });

  it('turns the tokens of the real buy into shares', () => {
    expect(sharesText('60480369', 8, 8, 'SNDK')).toBe('4.8384 SNDK shares');
    expect(sharesText(BigInt('85652730000'), 8, 8, 'SNDK')).toBe('6,852.22 SNDK shares');
    expect(ratioText(8)).toBe('8');
  });
});
