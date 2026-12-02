// The headline gap figure and sentence every page and card leads with.
import { describe, expect, it } from 'vitest';
import { bp, bpClass, bpPct, gapSizeText, gapFigure, costFigure } from '../lib/format';
import { todayShareText } from '../lib/share/shareText';

describe('bpPct', () => {
  it.each([
    [15.9, '+0.16%'],
    [-1103, '-11.03%'],
    [-0.3, '0.00%'],
    [0.4, '0.00%'],
    [null, '—'],
  ])('%s bp -> %s', (n, want) => {
    expect(bpPct(n)).toBe(want);
  });
});

describe('gap sentence', () => {
  it('names the venue first, so "on Base" never reads as where the cash price is', () => {
    expect(todayShareText('SNDKc', 15.9, 'price')).toBe('On Base, SNDKc is trading 0.16% (15.9 bp) above the cash price.');
  });
  it('gives every gap of 1 bp or more as percent and bp, the same form as the limits (owner, 2026-12-02)', () => {
    expect(gapSizeText(-3.2)).toBe('0.03% (3.2 bp)');
    expect(gapSizeText(3.8)).toBe('0.04% (3.8 bp)');
    expect(gapSizeText(-7)).toBe('0.07% (7.0 bp)');
    expect(gapSizeText(1)).toBe('0.01% (1.0 bp)');
    expect(gapSizeText(285.4)).toBe('2.9% (285.4 bp)');
  });
  it('card figures carry both units, like the sentences under them (owner, 2026-12-02)', () => {
    expect(gapFigure(3.8)).toBe('+0.04% (3.8 bp)');
    expect(gapFigure(-7)).toBe('-0.07% (7.0 bp)');
    expect(gapFigure(0.4)).toBe('+0.4 bp');
    expect(gapFigure(0.02)).toBe('0.0 bp');
    expect(gapFigure(null)).toBe('—');
    expect(costFigure(1.6)).toBe('0.016% (1.6 bp)');
    expect(costFigure(5.3)).toBe('0.053% (5.3 bp)');
    expect(costFigure(null)).toBe('—');
  });
  it('keeps gaps under 1 bp in bp only (0.00% looks like a mistake)', () => {
    expect(gapSizeText(-0.4)).toBe('0.4 bp');
  });
  it('calls a gap that shows as 0.0 bp level, with no sign and no colour', () => {
    expect(todayShareText('GOOGLc', 0.02, 'price')).toBe('On Base, GOOGLc is trading level with the cash price.');
    expect(todayShareText('GOOGLc', -0.04, 'price')).toBe('On Base, GOOGLc is trading level with the cash price.');
    expect(bp(0.02)).toBe('0.0 bp');
    expect(bp(-0.04)).toBe('0.0 bp');
    expect(bpClass(0.02)).toBe('');
    expect(bpClass(0.06)).toBe('basis-pos');
    expect(bpClass(-0.06)).toBe('basis-neg');
    expect(todayShareText('GOOGLc', -0.06, 'price')).toBe('On Base, GOOGLc is trading 0.1 bp below the cash price.');
  });
});
