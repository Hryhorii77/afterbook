import { describe, expect, it, vi } from 'vitest';

// A failed balance read is not an empty pool (2026-12-21): readPoolState reports a failed balanceOf as 0 with
// reservesRead false, and checkPoolPrice must call that unknown, not thin, so a real pool keeps its liquid mark.
const H = vi.hoisted(() => ({ read: { usdc: true, stock: true } }));
vi.mock('../lib/market/quote', async (orig) => ({
  ...(await orig<typeof import('../lib/market/quote')>()),
  readPoolState: async () => ({ reservesRead: H.read }),
  poolDepth: () => ({ usdcUsd: H.read.usdc ? 400_000 : 0, stockShares: 1, totalUsd: 1_000_000 }),
  midPriceUsd: () => 40,
}));

import { checkPoolPrice } from '../lib/stocks/discovery';

const stock = { symbol: 'HTZc', cashTicker: 'HTZ' } as never;
const check = () => checkPoolPrice(stock, {} as never, async () => 40);

describe('checkPoolPrice and unread balances', () => {
  it('reads a pool with both balances normally', async () => {
    H.read = { usdc: true, stock: true };
    expect((await check()).kind).toBe('ok');
  });
  it('calls a failed USDC read unknown, not thin', async () => {
    H.read = { usdc: false, stock: true };
    expect(await check()).toMatchObject({ kind: 'unknown', reason: 'reserves' });
  });
  it('calls a failed stock read unknown', async () => {
    H.read = { usdc: true, stock: false };
    expect(await check()).toMatchObject({ kind: 'unknown', reason: 'reserves' });
  });
});
