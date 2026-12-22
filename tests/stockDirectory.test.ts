import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STOCKS } from '../lib/stocks/tokens';

// /stocks' price per share and 24h volume over all pools (2026-12-23): it showed SNDKc's token price ($688, 8 shares)
// next to the Trade page's $85, and one pool's volume. Offline: Dexscreener, the chain and Next's data cache are fakes;
// the cache behaves like the real one: an old entry is served while it refreshes, and a refresh that throws keeps it.
const ONE = BigInt(10) ** BigInt(18);
const EIGHT = ONE * BigInt(8);
const fx = vi.hoisted(() => ({
  multipliers: {} as Record<string, bigint | null>,
  chain: 'ok' as 'ok' | 'down' | 'hangs',
  failFirst: 0,
  chainCalls: 0,
  cache: new Map<string, { at: number; value: unknown }>(),
  refreshes: [] as Promise<unknown>[],
}));
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...a: unknown[]) => Promise<unknown>, [key]: string[], { revalidate }: { revalidate: number }) =>
    async (...args: unknown[]) => {
      const k = key + JSON.stringify(args);
      const hit = fx.cache.get(k);
      const refresh = async () => {
        const value = await fn(...args);
        fx.cache.set(k, { at: Date.now(), value });
        return value;
      };
      if (!hit) return refresh();
      if (Date.now() - hit.at > revalidate * 1000) fx.refreshes.push(refresh().catch(() => {}));
      return hit.value;
    },
}));
vi.mock('../lib/server/redis', () => ({ redis: null }));
vi.mock('../lib/memes/memestocks', () => ({ getMemeBoard: async () => null }));
vi.mock('../lib/market/quote', () => ({
  MULTIPLIER_ONE: 1e18,
  TOKEN_ABI: [],
  getClient: () => ({
    multicall: async ({ contracts }: { contracts: { address: string }[] }) => {
      fx.chainCalls++;
      if (fx.chain === 'hangs') return new Promise(() => {});
      if (fx.chain === 'down' || fx.failFirst-- > 0) throw new Error('rpc down');
      return contracts.map((c) => {
        const m = fx.multipliers[c.address];
        return m == null ? { status: 'failure', error: new Error('no answer') } : { status: 'success', result: m };
      });
    },
  }),
}));

const addr = (n: number) => `0x${String(n).padStart(40, '0')}`;
const SNDK = STOCKS.find((s) => s.symbol === 'SNDKc')!.tokenAddress.toLowerCase();
const NVDA = STOCKS.find((s) => s.symbol === 'NVDAc')!.tokenAddress.toLowerCase();
const SMALL = '0xb20000000000000000000000000000000000abcd'; // listed, not tracked
const USDC = addr(1);
const pool = (n: number, volume: number | undefined, over: Record<string, unknown> = {}) => ({
  pairAddress: addr(100 + n),
  priceUsd: '688',
  priceNative: '688',
  priceChange: { h24: -4.8 },
  volume: { h24: volume },
  liquidity: { usd: 1_000_000 },
  marketCap: 2_000_000,
  baseToken: { address: SNDK },
  quoteToken: { address: USDC },
  ...over,
});
const of = (address: string) => pool(9, 1, { baseToken: { address } });

let batch: unknown[];
let pools: unknown[] | null; // null: each token has one pool with $10,000
let poolCalls: string[];
let poolFailures: Record<string, number>; // how many of a token's next volume reads fail
let view: (addresses?: string[]) => Promise<Record<string, { priceUsd: number | null; priceUnit: string; volume24Usd: number | null; change24Pct: number | null; onBaseUsd: number | null }>>;

beforeEach(async () => {
  Object.assign(fx, { multipliers: { [SNDK]: EIGHT, [NVDA]: ONE, [SMALL]: ONE }, chain: 'ok', failFirst: 0, chainCalls: 0, refreshes: [] });
  fx.cache.clear();
  batch = [pool(1, 1)];
  pools = null;
  poolCalls = [];
  poolFailures = {};
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string) => {
    if (!url.includes('/token-pairs/')) return Response.json(batch);
    const a = url.split('/').pop()!;
    poolCalls.push(a);
    if (poolFailures[a]-- > 0) return new Response('', { status: 429 });
    return Response.json(pools ?? [pool(1, 10_000, { baseToken: { address: a } })]);
  });
  vi.resetModules(); // a new instance: nothing in memory
  const { readStockMarkets } = await import('../lib/stocks/stockDirectory');
  view = (addresses = [SNDK]) => run(readStockMarkets(addresses));
});
afterEach(() => void vi.useRealTimers());

/** Steps the fake clock until the call (and any background refresh) is done, so waits cost no real time. */
async function run<T>(call: Promise<T>): Promise<T> {
  let done = false;
  const all = call.then(() => Promise.all(fx.refreshes));
  all.then(() => (done = true), () => (done = true));
  while (!done) await vi.advanceTimersByTimeAsync(100);
  return call;
}
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

describe('/stocks price', () => {
  it('multiplier 1: the token price is the share price', async () => {
    fx.multipliers[SNDK] = ONE;
    expect((await view())[SNDK]).toMatchObject({ priceUsd: 688, priceUnit: 'share' });
  });

  it('multiplier 8: divided to one share; the 24h move and the value on Base stay as they were', async () => {
    expect((await view())[SNDK]).toMatchObject({ priceUsd: 86, priceUnit: 'share', change24Pct: -4.8, onBaseUsd: 2_000_000 });
  });

  it('a stock quoted as the second token of its pool is divided too', async () => {
    batch = [pool(1, 5, { priceUsd: '2', priceNative: '0.0025', baseToken: { address: USDC }, quoteToken: { address: SNDK } })];
    const m = (await view())[SNDK];
    expect(m.priceUsd).toBeCloseTo(100, 6); // 2 / 0.0025 = $800 a token
    expect(m.priceUnit).toBe('share');
  });

  it('unreadable multiplier: the token price, marked per token, never assumed 1', async () => {
    batch = [of(SNDK), of(NVDA)];
    for (const bad of [null, BigInt(0)]) {
      fx.multipliers[SNDK] = bad;
      const m = await view([SNDK, NVDA]);
      expect(m[SNDK]).toMatchObject({ priceUsd: 688, priceUnit: 'token' });
      expect(m[NVDA]).toMatchObject({ priceUsd: 688, priceUnit: 'share' });
      later(2);
    }
  });

  it('one failed chain read is tried again', async () => {
    fx.failFirst = 1;
    expect((await view())[SNDK]).toMatchObject({ priceUsd: 86, priceUnit: 'share' });
  });

  it('a chain that never answers holds the page under 10 s', async () => {
    fx.chain = 'hangs';
    const t0 = Date.now();
    expect((await view())[SNDK]).toMatchObject({ priceUsd: 688, priceUnit: 'token', volume24Usd: 10_000 });
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});

describe('/stocks while the chain is down', () => {
  it('keeps the last good multipliers with fresh prices, for an hour, then says per token', async () => {
    await view();
    fx.chain = 'down';
    batch = [pool(1, 1, { priceUsd: '800' })];
    later(6);
    await view(); // serves the old set and refreshes
    expect((await view())[SNDK]).toMatchObject({ priceUsd: 100, priceUnit: 'share' }); // $800 a token now
    later(60);
    expect((await view())[SNDK]).toMatchObject({ priceUsd: 800, priceUnit: 'token' });
    fx.chain = 'ok';
    later(2);
    expect((await view())[SNDK]).toMatchObject({ priceUsd: 100, priceUnit: 'share' });
  });

  it('asks the chain again only after a minute, however many views, and leaves the volumes alone', async () => {
    await view();
    fx.chain = 'down';
    later(6);
    await view();
    const [chain, volumes] = [fx.chainCalls, poolCalls.length];
    for (let i = 0; i < 5; i++) await view();
    expect([fx.chainCalls, poolCalls.length]).toEqual([chain, volumes]);
    later(1.1);
    await view();
    expect(fx.chainCalls).toBeGreaterThan(chain);
  });

  it('views at the same moment share one read', async () => {
    await Promise.all([view(), view(), view()]);
    expect(fx.chainCalls).toBe(1);
    expect(poolCalls).toHaveLength(1);
  });

  it('a read missing one tracked stock does not replace the good set', async () => {
    batch = [of(SNDK), of(NVDA)];
    await view([SNDK, NVDA]);
    fx.multipliers[SNDK] = null;
    later(6);
    await view([SNDK, NVDA]);
    expect((await view([SNDK, NVDA]))[SNDK]).toMatchObject({ priceUsd: 86, priceUnit: 'share' });
  });

  it("a quiet page's first view in hours gets a fresh set, not an old one", async () => {
    await view();
    fx.multipliers[SNDK] = ONE * BigInt(16);
    later(180);
    expect((await view())[SNDK]).toMatchObject({ priceUsd: 43, priceUnit: 'share' });
  });
});

describe('/stocks 24h volume', () => {
  it('adds up all the pools, the same pool only once, whichever side the stock is on', async () => {
    pools = [
      pool(1, 10_000),
      pool(2, 5_000_000),
      pool(2, 5_000_000, { pairAddress: addr(102).toUpperCase().replace('0X', '0x') }),
      pool(3, 250, { baseToken: { address: USDC }, quoteToken: { address: SNDK } }),
      pool(4, undefined),
      pool(5, 999, { baseToken: { address: addr(7) } }), // not this token's pool
    ];
    expect((await view())[SNDK].volume24Usd).toBe(5_010_250);
  });

  it('a failed read is tried once more; with nothing kept it shows no volume, not one pool, and keeps the price', async () => {
    poolFailures = { [SNDK]: 1 };
    expect((await view())[SNDK].volume24Usd).toBe(10_000);
    expect(poolCalls).toHaveLength(2);
    fx.cache.clear();
    poolFailures = { [SNDK]: 2 };
    expect((await view())[SNDK]).toMatchObject({ volume24Usd: null, priceUsd: 86, change24Pct: -4.8 });
  });

  it('a rate-limited refresh keeps the last good volumes', async () => {
    await view();
    poolFailures = { [SNDK]: 99 };
    later(6);
    await view();
    expect((await view())[SNDK].volume24Usd).toBe(10_000);
  });

  it('tracked stocks are read first', async () => {
    batch = [of(SMALL), of(NVDA)];
    await view([SMALL, NVDA]);
    expect(poolCalls[0]).toBe(NVDA);
  });
});
