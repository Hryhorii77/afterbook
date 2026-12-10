import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { perTokenUsd, quoteTokenUsd, ratioLineEnd, ratioText, shareNoteText, sharesText, shownRatio } from '../lib/stocks/shareRatio';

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
    expect(sharesText(BigInt('86188230000'), 8, 8, 'SNDK')).toBe('6,895.06 SNDK shares'); // a wallet balance
    expect(ratioText(8)).toBe('8');
  });

  it('dust and empty amounts', () => {
    expect(sharesText('1', 8, 8, 'SNDK')).toBe('<0.0001 SNDK shares');
    expect(sharesText('0', 8, 8, 'SNDK')).toBe('0 SNDK shares');
    expect(sharesText('', 8, 8, 'SNDK')).toBe('0 SNDK shares');
  });

  it('singular from the rounded text', () => {
    expect(sharesText('99996', 5, 1, 'XYZ')).toBe('1 XYZ share'); // 0.99996 rounds to 1
    expect(sharesText('100001', 5, 1, 'XYZ')).toBe('1 XYZ share');
    expect(sharesText('110000', 5, 1, 'XYZ')).toBe('1.1 XYZ shares');
  });

  it('a ratio under 1 gives fewer shares than tokens', () => {
    expect(sharesText('200000000', 8, 0.5, 'XYZ')).toBe('1 XYZ share');
  });
});

describe('the explanation line', () => {
  it("shows the token's value from the quote", () => {
    const tokenUsd = perTokenUsd('60480369', 8, 440.85);
    expect(tokenUsd).toBeCloseTo(728.9, 0);
    expect(shareNoteText(8, 'SNDKc', 'SNDK', tokenUsd)).toBe('1 SNDKc stands for 8 SNDK shares (≈ $728.91 a token at this quote). Prices here are per share.');
  });

  it('cents below $1,000, whole dollars above', () => {
    expect(shareNoteText(8, 'X', 'Y', 99.6)).toContain('≈ $99.60 a token');
    expect(shareNoteText(8, 'X', 'Y', 728.916)).toContain('≈ $728.92 a token');
    expect(shareNoteText(8, 'X', 'Y', 1234.5)).toContain('≈ $1,235 a token');
  });

  it('uses only a quote for the side on screen', () => {
    const buy = { side: 'buy' as const, amountIn: '442000000', amountOut: '60480369', amountInUsd: 440.87, amountOutUsd: 440.85 };
    const sell = { side: 'sell' as const, amountIn: '50000000', amountOut: '364461600', amountInUsd: 364.7, amountOutUsd: 364.46 };
    expect(quoteTokenUsd(buy, 'buy', 8)).toBeCloseTo(728.9, 0);
    expect(quoteTokenUsd(sell, 'sell', 8)).toBeCloseTo(729.4, 0);
    // Just after switching sides the old quote can still be in state for a render: no value from it.
    expect(quoteTokenUsd(buy, 'sell', 8)).toBeNull();
    expect(quoteTokenUsd(sell, 'buy', 8)).toBeNull();
    expect(quoteTokenUsd(null, 'buy', 8)).toBeNull();
  });

  it('the stock page names dividends and splits only when the history has one', () => {
    expect(ratioLineEnd(false)).toBe('.');
    expect(ratioLineEnd(true)).toMatch(/dividends and splits/);
  });

  it('no line without a shown ratio (NVDAc, a failed read) or without a quote', () => {
    expect(shareNoteText(null, 'NVDAc', 'NVDA', 132.8)).toBeNull();
    expect(shareNoteText(8, 'SNDKc', 'SNDK', null)).toBeNull();
    expect(perTokenUsd('0', 8, 100)).toBeNull();
    expect(perTokenUsd('60480369', 8, 0)).toBeNull();
  });
});

// The stock page's ratio line is wired to the history (2026-12-10): a text check, since these components need the wallet.
describe('stock page wiring', () => {
  const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  it('ExecuteSection ends the ratio line with ratioLineEnd(hasCorporateActions)', () => {
    expect(src('app/components/markets/ExecuteSection.tsx')).toMatch(/\{ratioLineEnd\(hasCorporateActions\)\}/);
  });
  it("HomeClient passes whether this stock's history has an action", () => {
    expect(src('app/components/markets/HomeClient.tsx')).toMatch(/hasCorporateActions=\{!!corporateActions\?\.scanned && corporateActions\.actions\.some\(\(a\) => a\.symbol === symbol\)\}/);
  });
});
