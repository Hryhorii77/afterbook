// The last after-hours prices a plan link's page reads (getShutPrices, 2026-12-26): never another night's, never an old copy.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ value: null as unknown, fails: false, gets: 0, cache: new Map<string, unknown>() }));
vi.mock('server-only', () => ({}));
vi.mock('../lib/server/redis', () => ({
  redis: {
    get: async () => {
      fx.gets++;
      if (fx.fails) throw new Error('redis blip');
      return fx.value;
    },
  },
}));
// Next's data cache at its worst: a value is served however old it is; a thrown error is not kept.
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...a: unknown[]) => Promise<unknown>, key: string[]) => async (...args: unknown[]) => {
    const k = JSON.stringify([key, args]);
    if (fx.cache.has(k)) return fx.cache.get(k);
    const v = await fn(...args);
    fx.cache.set(k, v);
    return v;
  },
}));

import { getShutPrices } from '../lib/market/gapAlertsStore';

const MON = '2026-12-28T14:30:00.000Z';
const TUE = '2026-12-29T14:30:00.000Z';
const price = { usd: 1, at: 1, multiplier: 1 };
const saved = (open: string, ...symbols: string[]) => ({ at: 1, open, state: {}, seen: {}, multipliers: {}, missed: {}, events: [], refs: { open, prices: Object.fromEntries(symbols.map((s) => [s, price])) } });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-26T01:00:00Z') });
  Object.assign(fx, { value: null, fails: false, gets: 0, cache: new Map() });
});
afterEach(() => vi.useRealTimers());

it('one read for many views, and a stock added later shows within 10 minutes', async () => {
  fx.value = saved(MON, 'NVDAc');
  expect(Object.keys((await getShutPrices(MON))!.prices)).toEqual(['NVDAc']);
  fx.value = saved(MON, 'NVDAc', 'MUc');
  await getShutPrices(MON);
  expect(fx.gets).toBe(1);
  vi.advanceTimersByTime(10 * 60_000);
  expect(Object.keys((await getShutPrices(MON))!.prices)).toEqual(['NVDAc', 'MUc']);
  expect(fx.gets).toBe(2);
});

it('another night’s prices are refused, saved or cached', async () => {
  fx.value = saved(MON, 'NVDAc');
  expect(await getShutPrices(MON)).not.toBeNull();
  expect(await getShutPrices(TUE)).toBeNull();
});

it('a miss or a Redis error is null and not kept', async () => {
  expect(await getShutPrices(MON)).toBeNull();
  fx.fails = true;
  expect(await getShutPrices(MON)).toBeNull();
  Object.assign(fx, { fails: false, value: saved(MON, 'NVDAc') });
  expect(await getShutPrices(MON)).not.toBeNull();
});
