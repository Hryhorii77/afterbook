import { beforeEach, describe, expect, it, vi } from 'vitest';

// /stocks' price per share and 24h volume over all pools (2026-12-23): it showed SNDKc's token price ($688, 8 shares)
// next to the Trade page's $85, and one pool's volume. Offline: Dexscreener and the chain are fakes.
const ONE = BigInt(10) ** BigInt(18);
const fx = vi.hoisted(() => ({ multipliers: {} as Record<string, bigint | null>, chainDown: false }));
vi.mock('../lib/server/redis', () => ({ redis: null }));
vi.mock('../lib/memes/memestocks', () => ({ getMemeBoard: async () => null }));
vi.mock('../lib/market/quote', () => ({
  MULTIPLIER_ONE: 1e18,
  TOKEN_ABI: [],
  getClient: () => ({
    multicall: async ({ contracts }: { contracts: { address: string }[] }) => {
      if (fx.chainDown) throw new Error('rpc down');
      return contracts.map((c) => {
        const m = fx.multipliers[c.address];
        return m == null ? { status: 'failure', error: new Error('no answer') } : { status: 'success', result: m };
      });
    },
  }),
}));

import { fetchStockMarkets } from '../lib/stocks/stockDirectory';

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
beforeEach(() => {
  fx.multipliers = { [TOKEN]: ONE };
  fx.chainDown = false;
  batch = [pool(1, 10_000)];
  pools = [pool(1, 10_000)];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string) => {
    const body = url.includes('/token-pairs/') ? pools : batch;
    return typeof body === 'number' ? new Response('', { status: body }) : Response.json(body);
  });
});
const read = async () => (await fetchStockMarkets([TOKEN]))[TOKEN];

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

  it('unreadable multiplier: the token price, marked per token, never assumed 1', async () => {
    fx.multipliers[TOKEN] = null;
    expect(await read()).toMatchObject({ priceUsd: 688, priceUnit: 'token' });
    fx.multipliers[TOKEN] = BigInt(0);
    expect(await read()).toMatchObject({ priceUsd: 688, priceUnit: 'token' });
    fx.chainDown = true;
    expect(await read()).toMatchObject({ priceUsd: 688, priceUnit: 'token', volume24Usd: 10_000 });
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

  it('a failed read shows no volume, not one pool, and keeps the price', async () => {
    pools = 429;
    expect(await read()).toMatchObject({ volume24Usd: null, priceUsd: 688, change24Pct: -4.8 });
  });
});
