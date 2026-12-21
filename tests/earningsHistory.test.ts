import { beforeEach, describe, expect, it, vi } from 'vitest';

const r = vi.hoisted(() => ({ stored: [] as { score: number; member: string }[], fail: false }));
vi.mock('../lib/server/redis', () => ({
  redis: {
    zrange: async (_k: string, lo: number, hi: number) => {
      if (r.fail) throw new Error('down');
      return r.stored.filter((e) => e.score >= lo && e.score <= hi).map((e) => e.member);
    },
    zadd: async (_k: string, e: { score: number; member: string }) => void r.stored.push(e),
  },
}));

import { syncEarningsMoves } from '../lib/stocks/earningsHistory';

const closes = (days: [string, number][]) => ({
  chart: { result: [{ timestamp: days.map(([d]) => Date.parse(`${d}T14:30:00Z`) / 1000), indicators: { quote: [{ close: days.map(([, c]) => c) }] } }] },
});

describe('syncEarningsMoves', () => {
  beforeEach(() => {
    Object.assign(r, { stored: [], fail: false });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(closes([['2026-12-31', 100], ['2027-01-04', 110]]))));
    return () => vi.unstubAllGlobals();
  });
  const run = () => syncEarningsMoves([{ symbol: 'NVDAc', date: '2027-01-02' }]);

  it('stores a report once, and not when one within a week is there already (across a year end)', async () => {
    expect(await run()).toBe(1);
    expect(r.stored[0].member).toMatch(/^2027-01-02:10\.0000$/);
    expect(await run()).toBe(0);
    r.stored = [{ score: 20261229, member: '2026-12-29:1.0' }];
    expect(await run()).toBe(0);
    r.stored = [{ score: 20261001, member: '2026-10-01:1.0' }];
    expect(await run()).toBe(1);
  });
  it('starts nothing after its time budget', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let t = 0;
    const many = ['NVDAc', 'AAPLc', 'METAc', 'GOOGLc', 'AMZNc', 'MSFTc'].map((symbol) => ({ symbol, date: '2027-01-02' }));
    // The clock passes the budget after the four workers have each started one.
    expect(await syncEarningsMoves(many, 60_000, () => (t++ < 5 ? 0 : 60_000))).toBe(4);
    vi.restoreAllMocks();
  });
  it('stores nothing when Redis cannot say what is there', async () => {
    r.fail = true;
    expect(await run()).toBe(0);
    expect(r.stored).toEqual([]);
  });
});
