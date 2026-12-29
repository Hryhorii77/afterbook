// Pools too empty to have a price (2026-12-23: WRDc read +154% on a pool of $0).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DepthSample } from '../lib/market/depthSamples';
import type { TapeResult, TapeRow } from '../lib/market/tape';

const fx = vi.hoisted(() => ({ samples: [] as unknown[], reads: 0, hist: [] as string[] }));
vi.mock('../lib/market/depthSamples', async (orig) => ({
  ...(await orig<typeof import('../lib/market/depthSamples')>()),
  getRecentDepthSamples: async () => {
    fx.reads++;
    return fx.samples;
  },
}));
vi.mock('../lib/server/redis', () => ({ redis: { zrange: async () => fx.hist } }));

import { marketState, NO_MARKET_CLEAR_USD, NO_MARKET_DEPTH_USD, noMarketText, withoutPrice } from '../lib/market/liquidity';
import { noMarketSymbols, readMarkets } from '../lib/market/noMarket';
import { sampleFromRows, wasNoMarket } from '../lib/market/depthSamples';
import { toPublicTape } from '../lib/market/publicTape';
import { stockShareText } from '../lib/share/shareText';
import { getHistory } from '../lib/market/history';

const pool = (depthUsd: number | null, usdc: number | null = depthUsd == null ? null : depthUsd / 2, stock: number | null = depthUsd == null ? null : depthUsd / 2) => ({
  symbol: 'NIOc', depthUsd, usdcDepthUsd: usdc, stockDepthUsd: stock,
});
const hidden = async (p: ReturnType<typeof pool>) => (await noMarketSymbols([p])).has('NIOc');
const sample = (ts: number, d: number, n?: string[]): DepthSample => ({ ts, d: { NIOc: d }, ...(n ? { n } : {}) });

beforeEach(() => {
  fx.samples = [];
  fx.reads = 0;
  fx.hist = [];
});

describe('marketState', () => {
  it('has no market under $10,000, a real one from $15,000, and neither in between', () => {
    expect(marketState(pool(0))).toBe('none');
    expect(marketState(pool(NO_MARKET_DEPTH_USD - 1))).toBe('none');
    expect(marketState(pool(NO_MARKET_DEPTH_USD))).toBe('between');
    expect(marketState(pool(NO_MARKET_CLEAR_USD - 1))).toBe('between');
    expect(marketState(pool(NO_MARKET_CLEAR_USD))).toBe('real');
  });

  it('has no market when one side is empty, however deep it looks', () => {
    expect(marketState(pool(13_842, 0.27, 13_841))).toBe('none');
    expect(marketState(pool(300_000, 299_500, 500))).toBe('none');
    expect(marketState(pool(300_000, 1_200, 298_800))).toBe('between');
  });

  it('never calls a pool empty because a balance could not be read', () => {
    expect(marketState(pool(null))).toBe('unread');
    expect(marketState(pool(6_000, null, 6_000))).toBe('unread');
    // Nor real: the unread side may be the empty one.
    expect(marketState(pool(600_000, null, 600_000))).toBe('unread');
  });
});

describe('noMarketSymbols', () => {
  it('does not read Redis for a pool that is clearly empty or clearly real', async () => {
    expect(await hidden(pool(9_999))).toBe(true);
    expect(await hidden(pool(15_000))).toBe(false);
    expect(fx.reads).toBe(0);
  });

  it('keeps the last recorded state in between, so a pool near the line does not flicker', async () => {
    fx.samples = [sample(2, 12_000, ['NIOc']), sample(1, 20_000, [])];
    expect(await hidden(pool(12_000))).toBe(true);
    fx.samples = [sample(2, 12_000, []), sample(1, 9_000, ['NIOc'])];
    expect(await hidden(pool(12_000))).toBe(false);
  });

  it('without a recorded state: hidden in between, shown when unread', async () => {
    expect(await hidden(pool(12_000))).toBe(true);
    expect(await hidden(pool(null))).toBe(false);
    fx.samples = [sample(1, 100, ['NIOc'])];
    expect(await hidden(pool(null))).toBe(true);
  });
});

describe('one balance read fails', () => {
  it('a hidden one-sided pool stays hidden, and a deep one keeps its price', async () => {
    fx.samples = [sample(1, 300_000, ['NIOc'])];
    expect(await hidden(pool(300_000, null, 300_000))).toBe(true);
    fx.samples = [sample(1, 300_000, [])];
    expect(await hidden(pool(300_000, null, 300_000))).toBe(false);
    fx.samples = [];
    expect(await hidden(pool(300_000, null, 300_000))).toBe(false);
  });
});

describe('the recorded state', () => {
  it('is saved with the depths, and read from older samples by depth', () => {
    const rows = [{ symbol: 'NIOc', depthUsd: 9_200, noMarket: true }, { symbol: 'NVDAc', depthUsd: 4e6, noMarket: false }];
    expect(sampleFromRows(rows, 5)).toEqual({ ts: 5, d: { NIOc: 9_200, NVDAc: 4_000_000 }, n: ['NIOc'] });
    expect(wasNoMarket([sample(1, 9_000)], 'NIOc')).toBe(true);
    expect(wasNoMarket([sample(2, 12_000), sample(1, 20_000)], 'NIOc')).toBe(false);
    expect(wasNoMarket([sample(1, 12_000)], 'NIOc')).toBe(null);
  });
});

describe('a failed read is never recorded as fact', () => {
  it('an unread pool in the newest sample leaves the older state standing', () => {
    expect(wasNoMarket([{ ts: 2, d: { NIOc: null }, n: [] }, sample(1, 12_000, ['NIOc'])], 'NIOc')).toBe(true);
  });

  it('a fallback is saved as undecided and skipped when read', async () => {
    const r = await readMarkets([pool(12_000)]);
    expect([r.none.has('NIOc'), r.undecided.has('NIOc')]).toEqual([true, true]);
    const s = sampleFromRows([{ symbol: 'NIOc', depthUsd: 12_000, noMarket: true, marketUndecided: true }], 9);
    expect(s).toEqual({ ts: 9, d: { NIOc: 12_000 }, n: [], u: ['NIOc'] });
    expect(wasNoMarket([s, sample(1, 20_000, [])], 'NIOc')).toBe(false);
  });
});

describe('what people and agents get', () => {
  const row = withoutPrice({ symbol: 'WRDc', cashTicker: 'WRD', name: 'WeRide Inc.', cashLastUsd: 3, cashPriceType: 'regular', cashAsOfMs: 5, closeUsd: 3, onchainMidUsd: 7.62, basisBp: 15_407, depthUsd: 0 } as unknown as TapeRow);
  const tape = { rows: [row], fetchedAt: 1, session: { state: 'closed-overnight', label: 'x', nyTime: '1' } } as unknown as TapeResult;

  it('the public tape keeps the fields, null, with the reason', () => {
    expect(toPublicTape(tape).rows[0]).toEqual({ symbol: 'WRDc', cashUsd: 3, midUsd: null, basisBp: null, depthUsd: 0, thinPool: true, noPriceReason: noMarketText('WRDc'), cashSource: 'yahoo', cashPriceType: 'regular', cashAsOf: 5, cashCheck: null, overnight: null });
  });

  it('the shared sentence gives no gap', () => {
    expect(stockShareText(row, tape)).toBe('WeRide (WRD) has no real market on Base yet: its pool is almost empty.');
  });

  it('old gap samples taken under $10,000 are left out', async () => {
    fx.hist = ['1000:50.00:9999', '2000:60.00:10000', '3000:70.00'];
    expect((await getHistory('NIOc', 0)).map((s) => s.ts)).toEqual([2000, 3000]);
  });
});
