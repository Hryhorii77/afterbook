import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// /stocks' price per share and 24h volume over all pools (2026-12-23): it showed SNDKc's token price ($688, 8 shares)
// next to the Trade page's $85, and one pool's volume. Offline: Dexscreener and the chain are fakes.
const ONE = BigInt(10) ** BigInt(18);
const fx = vi.hoisted(() => ({ multipliers: {} as Record<string, bigint | null>, chainDown: false, chainHangs: false, failFirst: 0, chainCalls: 0 }));
vi.mock('../lib/server/redis', () => ({ redis: null }));
vi.mock('../lib/memes/memestocks', () => ({ getMemeBoard: async () => null }));
vi.mock('../lib/market/quote', () => ({
  MULTIPLIER_ONE: 1e18,
  TOKEN_ABI: [],
  getClient: () => ({
    multicall: async ({ contracts }: { contracts: { address: string }[] }) => {
      fx.chainCalls++;
      if (fx.chainHangs) return new Promise(() => {});
      if (fx.failFirst-- > 0) throw new Error('rpc blip');
      if (fx.chainDown) throw new Error('rpc down');
      return contracts.map((c) => {
        const m = fx.multipliers[c.address];
        return m == null ? { status: 'failure', error: new Error('no answer') } : { status: 'success', result: m };
      });
    },
  }),
}));

import { fetchStockMarkets, MultipliersUnreadable, readStockMarkets } from '../lib/stocks/stockDirectory';
import { STOCKS } from '../lib/stocks/tokens';

let clock = 1_800_000_000_000; // each test an hour on, past the 30 s the "per token" answer is reused
const addr = (n: number) => `0x${String(n).padStart(40, '0')}`;
const TOKEN = '0xb20000000000000000000000000000000000abcd';
const USDC = addr(1);
const pool = (n: number, volume: number | undefined, over: Record<string, unknown> = {}) => ({
  pairAddress: addr(100 + n),
  priceUsd: '688',
  priceNative: '688',
  priceChange: { h24: -4.8 },
  volume: { h24: volume },
  liquidity: { usd: 1_000_000 },
  marketCap: 2_000_000,
  baseToken: { address: TOKEN },
  quoteToken: { address: USDC },
  ...over,
});

let batch: unknown[];
let pools: unknown[] | number;
let poolCalls: string[];
let poolFailures: Record<string, number>; // how many times a token's volume read fails first
afterEach(() => void vi.useRealTimers());
beforeEach(() => {
  fx.multipliers = { [TOKEN]: ONE };
  Object.assign(fx, { chainDown: false, chainHangs: false, failFirst: 0, chainCalls: 0 });
  poolCalls = [];
  poolFailures = {};
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: (clock += 3_600_000) });
  batch = [pool(1, 10_000)];
  pools = [pool(1, 10_000)];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string) => {
    const isPools = url.includes('/token-pairs/');
    const a = url.split('/').pop()!;
    if (isPools) poolCalls.push(a);
    if (isPools && poolFailures[a]-- > 0) return new Response('', { status: 429 });
    const body = isPools ? pools : batch;
    return typeof body === 'number' ? new Response('', { status: body }) : Response.json(body);
  });
});
/** Steps the fake clock until the call is done, so waits and timeouts cost no real time. */
async function run<T>(call: Promise<T>): Promise<T> {
  let done = false;
  const end = () => void (done = true);
  call.then(end, end);
  while (!done) await vi.advanceTimersByTimeAsync(100);
  return call;
}
const read = async () => (await run(fetchStockMarkets([TOKEN])))[TOKEN];

describe('/stocks price', () => {
  it('multiplier 1: the token price is the share price', async () => {
    expect(await read()).toMatchObject({ priceUsd: 688, priceUnit: 'share' });
  });

  it('multiplier 8: divided to one share; the 24h move and the value on Base stay as they were', async () => {
    fx.multipliers[TOKEN] = ONE * BigInt(8);
    expect(await read()).toMatchObject({ priceUsd: 86, priceUnit: 'share', change24Pct: -4.8, onBaseUsd: 2_000_000 });
  });

  it('a stock quoted as the second token of its pool is divided too', async () => {
    fx.multipliers[TOKEN] = ONE * BigInt(8);
    batch = [pool(1, 5, { priceUsd: '2', priceNative: '0.0025', baseToken: { address: USDC }, quoteToken: { address: TOKEN } })];
    const m = await read();
    expect(m.priceUsd).toBeCloseTo(100, 6); // 2 / 0.0025 = $800 a token
    expect(m.priceUnit).toBe('share');
  });

  const OTHER = '0xb20000000000000000000000000000000000ffff';
  it('unreadable multiplier: the token price, marked per token, never assumed 1', async () => {
    batch = [pool(1, 1), pool(2, 1, { baseToken: { address: OTHER } })];
    for (const bad of [null, BigInt(0)]) {
      fx.multipliers = { [TOKEN]: bad, [OTHER]: ONE };
      const m = await run(fetchStockMarkets([TOKEN, OTHER]));
      expect(m[TOKEN]).toMatchObject({ priceUsd: 688, priceUnit: 'token' });
      expect(m[OTHER]).toMatchObject({ priceUsd: 688, priceUnit: 'share' });
    }
  });

  it('one failed chain read is tried again', async () => {
    fx.multipliers[TOKEN] = ONE * BigInt(8);
    fx.failFirst = 1;
    expect(await read()).toMatchObject({ priceUsd: 86, priceUnit: 'share' });
  });

  it('chain down: throws, so the cache keeps its last good prices; with nothing cached the page says per token', async () => {
    fx.chainDown = true;
    await expect(run(fetchStockMarkets([TOKEN]))).rejects.toBeInstanceOf(MultipliersUnreadable);
    fx.chainCalls = 0;
    const view = () => run(readStockMarkets([TOKEN], fetchStockMarkets as never));
    expect((await view())[TOKEN]).toMatchObject({ priceUsd: 688, priceUnit: 'token', volume24Usd: 10_000 });
    const calls = fx.chainCalls;
    await view(); // reused for 30 s
    expect(fx.chainCalls).toBe(calls);
    fx.chainDown = false;
    vi.setSystemTime(Date.now() + 31_000);
    expect((await view())[TOKEN]).toMatchObject({ priceUnit: 'share' });
  });

  it('a chain that never answers is given up on after two 4 s tries', async () => {
    fx.chainHangs = true;
    const t0 = Date.now();
    await expect(run(fetchStockMarkets([TOKEN]))).rejects.toBeInstanceOf(MultipliersUnreadable);
    expect(fx.chainCalls).toBe(2);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});

describe('/stocks 24h volume', () => {
  it('adds up all the pools, the same pool only once, whichever side the stock is on', async () => {
    pools = [
      pool(1, 10_000),
      pool(2, 5_000_000),
      pool(2, 5_000_000, { pairAddress: addr(102).toUpperCase().replace('0X', '0x') }),
      pool(3, 250, { baseToken: { address: USDC }, quoteToken: { address: TOKEN } }),
      pool(4, undefined),
      pool(5, 999, { baseToken: { address: addr(7) } }), // not this token's pool
    ];
    expect((await read()).volume24Usd).toBe(5_010_250);
  });

  it('a failed read is tried once more', async () => {
    poolFailures = { [TOKEN]: 1 };
    expect((await read()).volume24Usd).toBe(10_000);
    expect(poolCalls).toHaveLength(2);
  });

  it('tracked stocks are read first', async () => {
    const nvda = STOCKS.find((s) => s.symbol === 'NVDAc')!.tokenAddress.toLowerCase();
    batch = [pool(1, 1), pool(2, 1, { baseToken: { address: nvda } })];
    await run(fetchStockMarkets([TOKEN, nvda]));
    expect(poolCalls[0]).toBe(nvda);
  });

  it('a failed read shows no volume, not one pool, and keeps the price', async () => {
    pools = 429;
    expect(await read()).toMatchObject({ volume24Usd: null, priceUsd: 688, change24Pct: -4.8 });
  });
});
