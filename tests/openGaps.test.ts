// The gap at the open (2026-12-18): the pool's call while the market was shut, against what the real stock did.
import { describe, expect, it } from 'vitest';
import { breakBefore, joinSamples, openGapSummaries, openGaps, similarOpens, CALL_MIN_BP, type OpenGap } from '../lib/market/openGaps';

const T = (iso: string) => Date.parse(iso);
// One open: Tue 2026-12-15, 9:30 ET = 14:30 UTC. The stock's last price is 100.
function day(opts: { callBp: number; move30Bp: number; move90Bp?: number; depth?: number; date?: string }) {
  const d = opts.date ?? '2026-12-15';
  const stock0 = 100;
  const s30 = stock0 * (1 + opts.move30Bp / 1e4);
  const s90 = stock0 * (1 + (opts.move90Bp ?? opts.move30Bp) / 1e4);
  const rows = [
    // 03:55 ET: closed-overnight, the pool's call against the last price.
    { ts: T(`${d}T08:55:00Z`), bp: opts.callBp, stock: stock0 },
    // 08:00 ET: pre-market, against the pre-market price: never the call.
    { ts: T(`${d}T13:00:00Z`), bp: 3, stock: s30 },
    { ts: T(`${d}T15:00:00Z`), bp: 2, stock: s30 },
    { ts: T(`${d}T16:00:00Z`), bp: -1, stock: s90 },
  ];
  return {
    gaps: rows.map((r) => ({ ts: r.ts, basisBp: r.bp, depthUsd: opts.depth ?? 2_000_000 })),
    prices: rows.map((r) => ({ ts: r.ts, priceUsd: r.stock * (1 + r.bp / 1e4) })),
  };
}
const NOW = T('2026-12-18T00:00:00Z');

describe('breakBefore', () => {
  it('names the break before each open', () => {
    expect(breakBefore('2026-12-15')).toBe('overnight');
    expect(breakBefore('2026-12-14')).toBe('weekend'); // a Monday
    expect(breakBefore('2026-11-27')).toBe('holiday'); // after Thanksgiving
    expect(breakBefore('2026-12-28')).toBe('holiday'); // a Monday after Christmas on a Friday
  });
});

describe('openGaps', () => {
  it("takes the call from the last fully-closed sample (not pre-market) and measures the stock's move from that price", () => {
    const { gaps, prices } = day({ callBp: 100, move30Bp: 200, move90Bp: 50 });
    const [o] = openGaps(gaps, prices, NOW);
    expect(o).toMatchObject({ date: '2026-12-15', after: 'overnight', call: { gapBp: 100, thinPool: false }, stockMove30Bp: 200, stockMove90Bp: 50, followedPct30: 200, gapAt30Bp: 2, gapAt90Bp: -1 });
  });
  it('leaves out an open whose 90-minute mark has not passed, and samples the two series do not share', () => {
    const { gaps, prices } = day({ callBp: 100, move30Bp: 200 });
    expect(openGaps(gaps, prices, T('2026-12-15T15:30:00Z'))).toEqual([]);
    expect(joinSamples(gaps, prices.slice(1))).toHaveLength(3);
  });
  it('a call under 5 bp has no followed share', () => {
    const { gaps, prices } = day({ callBp: 3, move30Bp: 50 });
    expect(openGaps(gaps, prices, NOW)[0].followedPct30).toBeNull();
  });
});

describe('summaries', () => {
  it(`count calls of at least ${CALL_MIN_BP} bp with the pool not thin; direction and the median share`, () => {
    const a = day({ callBp: 100, move30Bp: 150, date: '2026-12-15' }); // same way, 150%
    const b = day({ callBp: -80, move30Bp: 40, date: '2026-12-16' }); // the other way
    const c = day({ callBp: 60, move30Bp: 60, date: '2026-12-14' }); // a weekend open, 100%
    const thin = day({ callBp: 500, move30Bp: -500, date: '2026-12-17', depth: 50_000 }); // left out of the summary
    const small = day({ callBp: 4, move30Bp: 30, date: '2026-12-11' }); // too small a call
    const all = [a, b, c, thin, small];
    const opens = openGaps(all.flatMap((x) => x.gaps), all.flatMap((x) => x.prices), NOW);
    expect(opens).toHaveLength(5);
    const s = openGapSummaries(opens);
    expect(s.all).toMatchObject({ opens: 5, calls: 3, medianAbsCallBp: 80 });
    expect(s.all.sameDirectionPct).toBeCloseTo(66.7, 1);
    expect(s.all.medianFollowedPct30).toBe(100);
    expect(s.weekend).toMatchObject({ opens: 1, calls: 1, sameDirectionPct: 100 });
    expect(s.holiday).toMatchObject({ opens: 0, calls: 0, sameDirectionPct: null });
  });
});

describe('the call comes from the break right before the open (review of #305)', () => {
  it('a night with no closed sample has no call, even with an older closed sample within 4 days', () => {
    const mon = day({ callBp: 300, move30Bp: 10, date: '2026-12-14' });
    // Tuesday's open: the samples between Monday's session and Tuesday 9:30 are all missing.
    const tue = day({ callBp: 50, move30Bp: 40, date: '2026-12-15' });
    const gaps = [...mon.gaps, ...tue.gaps.slice(1)];
    const prices = [...mon.prices, ...tue.prices.slice(1)];
    const opens = openGaps(gaps, prices, NOW);
    expect(opens.map((o) => o.date)).toEqual(['2026-12-14']);
  });
});

describe('similarOpens', () => {
  const o = (gapBp: number, move: number | null, thinPool: boolean | null = false) => ({ call: { ts: 1, gapBp, thinPool }, stockMove30Bp: move }) as OpenGap;
  it('counts opens on the same side, from half to twice the gap, that were not thin and have a price', () => {
    const opens = [o(-40, -30), o(-160, 20), o(-80, -100, null), o(-39, -1), o(-161, -1), o(80, 90), o(-80, null), o(-80, -5, true)];
    expect(similarOpens(opens, -80)).toEqual({ fromBp: -160, toBp: -40, opens: 3, movedSameWay: 2, medianStockMove30Bp: -30 });
    expect(similarOpens(opens, 80)).toEqual({ fromBp: 40, toBp: 160, opens: 1, movedSameWay: 1, medianStockMove30Bp: null });
  });
  it('says nothing about a gap in the noise, and never counts a call in it', () => {
    expect(similarOpens([o(8, 5)], 9.9)).toBeNull();
    expect(similarOpens([o(8, 5)], NaN)).toBeNull();
    expect(similarOpens([o(8, 5)], 12)).toMatchObject({ opens: 0, movedSameWay: 0 });
  });
});
