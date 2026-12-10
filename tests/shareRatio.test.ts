import { describe, expect, it } from 'vitest';
import { perTokenUsd, ratioText, shareNoteText, sharesText, shownRatio } from '../app/components/swap/useShareRatio';

// The swap panel's shares-per-token display (2026-12-10): a real SNDKc buy of $442 got 0.6048 SNDKc next to a $91.36
// price, which looked wrong until read as 4.84 shares at 8 shares per token.
const ONE = BigInt(10) ** BigInt(18);
const ratioOf = (x: number) => shownRatio(BigInt(Math.round(x * 1e6)) * BigInt(10) ** BigInt(12));

describe('which ratios are shown', () => {
  it('a split is shown, dividend drift is not', () => {
    expect(shownRatio(ONE * BigInt(8))).toBe(8);
    expect(shownRatio(ONE)).toBeNull();
    expect(ratioOf(1.0005)).toBeNull(); // reinvested dividends (NVDAc and others)
  });

  it('the 5% line, both ways', () => {
    expect(ratioOf(1.05)).toBe(1.05);
    expect(ratioOf(1.0499)).toBeNull();
    expect(ratioOf(0.95)).toBe(0.95);
    expect(ratioOf(0.9501)).toBeNull();
    expect(ratioOf(0.5)).toBe(0.5); // a reverse split
  });

  it('nothing for a zero ratio', () => {
    expect(shownRatio(BigInt(0))).toBeNull();
  });
});

describe('shares text', () => {
  it('turns the tokens of the real buy into shares', () => {
    expect(sharesText('60480369', 8, 8, 'SNDK')).toBe('4.8384 SNDK shares');
    expect(ratioText(8)).toBe('8');
  });

  it('dust and empty amounts', () => {
    expect(sharesText('1', 8, 8, 'SNDK')).toBe('<0.0001 SNDK shares');
    expect(sharesText('0', 8, 8, 'SNDK')).toBe('0 SNDK shares');
    expect(sharesText('', 8, 8, 'SNDK')).toBe('0 SNDK shares');
  });

  it('a ratio under 1 gives fewer shares than tokens', () => {
    expect(sharesText('200000000', 8, 0.5, 'XYZ')).toBe('1 XYZ shares');
  });
});

describe('the explanation line', () => {
  it("shows the token's value from the quote", () => {
    const tokenUsd = perTokenUsd('60480369', 8, 440.85);
    expect(tokenUsd).toBeCloseTo(728.9, 0);
    expect(shareNoteText(8, 'SNDKc', 'SNDK', tokenUsd)).toBe('1 SNDKc stands for 8 SNDK shares (≈ $729 a token at this quote). Prices here are per share.');
  });

  it('no line without a shown ratio (NVDAc, a failed read) or without a quote', () => {
    expect(shareNoteText(null, 'NVDAc', 'NVDA', 132.8)).toBeNull();
    expect(shareNoteText(8, 'SNDKc', 'SNDK', null)).toBeNull();
    expect(perTokenUsd('0', 8, 100)).toBeNull();
    expect(perTokenUsd('60480369', 8, 0)).toBeNull();
  });
});
