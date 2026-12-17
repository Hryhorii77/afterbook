// The open-gaps store (2026-12-18): a miss is never cached (review of #305), and only a whole saved answer is read.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ value: null as unknown, fails: false, gets: 0, cache: new Map<string, unknown>() }));
vi.mock('../lib/server/redis', () => ({
  redis: {
    get: async () => {
      fx.gets++;
      if (fx.fails) throw new Error('redis blip');
      return fx.value;
    },
  },
}));
// Next's data cache as it behaves: a value is kept, a thrown error is not.
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, key: string[]) => async () => {
    const k = key.join();
    if (fx.cache.has(k)) return fx.cache.get(k);
    const v = await fn();
    fx.cache.set(k, v);
    return v;
  },
}));

import { getOpenGaps, isSaved } from '../lib/market/openGapsStore';

const sum = { opens: 0, calls: 0, sameDirectionPct: null, medianFollowedPct30: null, medianAbsCallBp: null, medianAbsGapAt30Bp: null };
const SAVED = { at: 2, since: 1, stocks: {}, pooled: { all: sum, overnight: sum, weekend: sum, holiday: sum } };

beforeEach(() => {
  fx.value = null;
  fx.fails = false;
  fx.gets = 0;
  fx.cache = new Map();
});

describe('getOpenGaps', () => {
  it('before the first cron run: null, and the next call reads again (not stuck for an hour)', async () => {
    expect(await getOpenGaps()).toBeNull();
    fx.value = SAVED;
    expect(await getOpenGaps()).toEqual(SAVED);
    expect(fx.gets).toBe(2);
    expect(await getOpenGaps()).toEqual(SAVED);
    expect(fx.gets).toBe(2); // now cached
  });
  it('a Redis error is a miss, not a cached null', async () => {
    fx.fails = true;
    expect(await getOpenGaps()).toBeNull();
    fx.fails = false;
    fx.value = SAVED;
    expect(await getOpenGaps()).toEqual(SAVED);
  });
});

describe('isSaved', () => {
  it('takes only a whole answer: arrays for stocks or pooled are refused', () => {
    expect(isSaved(SAVED)).toBe(true);
    expect(isSaved({ ...SAVED, stocks: [] })).toBe(false);
    expect(isSaved({ ...SAVED, pooled: [] })).toBe(false);
    expect(isSaved({ ...SAVED, at: '2' })).toBe(false);
    expect(isSaved(null)).toBe(false);
  });
});
