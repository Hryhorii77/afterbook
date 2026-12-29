import { beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ hash: new Map<string, unknown>(), calls: [] as string[], fail: false, open: 100 as number | null, asOfMs: 0 }));
vi.mock('../lib/server/redis', () => ({
  redis: {
    hsetnx: async (_k: string, f: string, v: unknown) => {
      fx.calls.push('hsetnx');
      if (fx.fail) throw new Error('redis down');
      if (fx.hash.has(f)) return 0;
      fx.hash.set(f, v);
      return 1;
    },
    hexists: async (_k: string, f: string) => (fx.calls.push('hexists'), fx.hash.has(f) ? 1 : 0),
    expire: async () => (fx.calls.push('expire'), 1),
  },
}));
vi.mock('../lib/market/tape', () => ({ fetchCashPrice: async (t: string) => ({ price: 101, asOfMs: fx.asOfMs, openUsd: t === 'TSLA' ? fx.open : 100 }) }));

import { LOG_UNTIL, nightEntries, recordNightLog, summarizeNightLog, type NightHour, type NightOpen } from '../lib/market/nightLog';
import { CHAINLINK_FEEDS } from '../lib/market/chainlink';
import type { TapeResult, TapeRow } from '../lib/market/tape';

const row = (symbol: string, night: number | null, mid = 100.1): TapeRow =>
  ({ symbol, cashTicker: symbol.replace(/c$/, ''), name: symbol, cashLastUsd: 100, cashAsOfMs: 1, cashPriceType: 'regular', cashStale: false, closeUsd: 100, closeAsOfMs: 1, onchainMidUsd: mid, basisBp: 0, depthUsd: 2_000_000, multiplier: 1, nextEarningsDate: null, overnight: night == null ? null : { usd: night, asOfMs: 2 }, chainlink: night == null ? null : { usd: night, asOfMs: 2 } }) as TapeRow;
const tape = (rows: TapeRow[]) => ({ rows, session: { state: 'closed-overnight', label: '', nyTime: '', dateKey: '2026-12-29', nextOpenIso: '2026-12-30T14:30:00.000Z' } }) as Pick<TapeResult, 'rows' | 'session' | 'error'>;
const at = (iso: string) => Date.parse(iso);
const night = tape([row('NVDAc', 96), row('AAPLc', null), row('METAc', 101, 101)]);

beforeEach(() => Object.assign(fx, { hash: new Map(), calls: [], fail: false, open: 100, asOfMs: at('2026-12-30T14:36:00Z') }));

describe('the night log', () => {
  it('per stock: both gaps, and what the plan says from each', () => {
    const e = nightEntries(night);
    expect(e.NVDAc).toMatchObject({ close: 100, night: 96, closeBp: 10, plan: 'wait', planByNight: 'wait' });
    expect(e.NVDAc.nightBp).toBeCloseTo(427.1, 1);
    expect(e.AAPLc).toMatchObject({ night: null, nightBp: null, plan: 'buy', planByNight: null });
    // The stock and the pool rose together: from the close the plan waits, from the night price it would buy.
    expect(e.METAc).toMatchObject({ plan: 'wait', planByNight: 'buy' });
  });
  it('once per night hour, filed under the day the night leads to', async () => {
    expect(await recordNightLog(night, at('2026-12-30T03:00:20Z'))).toBe('hour'); // Tuesday 22:00
    expect(await recordNightLog(night, at('2026-12-30T03:05:20Z'))).toBeNull();
    fx.calls.length = 0;
    expect(await recordNightLog(night, at('2026-12-30T03:10:20Z'))).toBeNull();
    expect(fx.calls).toEqual([]); // the hour's other ten runs ask Redis nothing
    expect(await recordNightLog(night, at('2026-12-30T08:00:20Z'))).toBe('hour'); // Wednesday 03:00
    expect([...fx.hash.keys()]).toEqual(['2026-12-30|22', '2026-12-30|03']);
    expect(JSON.stringify([...fx.hash.values()])).not.toMatch(/0x|wallet/);
  });
  it('the opening price once, and only from today’s trades', async () => {
    fx.asOfMs = at('2026-12-29T21:00:00Z');
    expect(await recordNightLog(night, at('2026-12-30T14:35:20Z'))).toBeNull();
    fx.asOfMs = at('2026-12-30T14:39:00Z');
    expect(await recordNightLog(night, at('2026-12-30T14:40:20Z'))).toBe('open');
    expect(await recordNightLog(night, at('2026-12-30T14:45:20Z'))).toBeNull();
    expect(Object.keys((fx.hash.get('2026-12-30|open') as NightOpen).opens)).toHaveLength(Object.keys(CHAINLINK_FEEDS).length);
  });
  it('a stock still without an opening price: tried again, then saved without it', async () => {
    fx.open = null;
    expect(await recordNightLog(night, at('2026-12-30T14:40:20Z'))).toBeNull();
    expect(await recordNightLog(night, at('2026-12-30T14:55:20Z'))).toBe('open');
    expect((fx.hash.get('2026-12-30|open') as NightOpen).opens).not.toHaveProperty('TSLAc');
  });
  it('nothing on a weekend, by day, on old rows, or after the two weeks; and a Redis failure never throws', async () => {
    for (const iso of ['2026-12-26T17:00:20Z', '2026-12-30T18:00:20Z', '2026-12-31T22:05:20Z', '2027-01-01T14:40:20Z']) expect(await recordNightLog(night, at(iso))).toBeNull();
    expect(await recordNightLog({ ...night, error: 'x' }, at('2026-12-30T03:00:20Z'))).toBeNull();
    expect(await recordNightLog(night, LOG_UNTIL + 1)).toBeNull();
    expect(fx.calls).toEqual([]);
    fx.fail = true;
    expect(await recordNightLog(night, at('2026-12-30T03:00:20Z'))).toBeNull();
  });
  it('the answer: the last hour of each night against the open', () => {
    const e = (nightUsd: number, differs = false) => ({ close: 100, night: nightUsd, mid: 100, closeBp: 0, nightBp: 0, plan: 'buy' as const, planByNight: differs ? ('wait' as const) : ('buy' as const) });
    const log: Record<string, NightHour | NightOpen> = {
      '2026-12-30|22': { at: 1, stocks: { A: e(99), B: e(100.5) } },
      '2026-12-30|03': { at: 2, stocks: { A: e(96, true), B: e(103) } },
      '2026-12-30|open': { at: 3, opens: { A: 96, B: 103, C: 5 } },
      '2026-12-31|03': { at: 4, stocks: { A: e(98) } },
      '2026-12-31|open': { at: 5, opens: { A: 100 } },
      '2027-01-04|22': { at: 6, stocks: { A: e(98) } }, // no open logged yet
    };
    expect(summarizeNightLog(log)).toMatchObject({ nights: 2, nightsNightNearer: 1, stockNights: 3, stockNightsNightNearer: 2, hours: 6, planDiffers: 1, medianMissNightPct: 0 });
  });
});
