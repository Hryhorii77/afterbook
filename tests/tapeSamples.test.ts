import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TapeRow } from '../lib/market/tape';

const sample = vi.fn();
const price = vi.fn();
vi.mock('../lib/market/history', async (real) => ({ ...(await real<object>()), recordSample: (...a: unknown[]) => sample(...a) }));
vi.mock('../lib/market/volatility', async (real) => ({ ...(await real<object>()), recordPriceSample: (...a: unknown[]) => price(...a) }));

// One pool for every stock: raw price 720 USDC a token. `shares` is what multiplier() answers, null when it can't be read.
const fx = vi.hoisted(() => ({ shares: null as bigint | null, checked: [] as unknown[], usdc: BigInt(500_000e6) }));
vi.mock('../lib/market/quote', async (real) => ({
  ...(await real<object>()),
  readPoolState: async () => ({
    sqrtPriceX96: BigInt(Math.round(Math.sqrt(100 / 720) * 2 ** 96)),
    tick: 0,
    liquidity: BigInt(1),
    multiplier: fx.shares ?? BigInt(1e18),
    multiplierRead: fx.shares != null,
    usdcReserveRaw: fx.usdc,
    stockReserveRaw: BigInt(1000e8),
    feePpm: 500,
  }),
}));
vi.mock('../lib/stocks/corporateActions', () => ({ checkMultiplierChange: async (...a: unknown[]) => (fx.checked.push(a), null) }));
vi.mock('../lib/market/depthSamples', async (real) => ({ ...(await real<object>()), getRecentDepthSamples: async () => [] }));
vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ chart: { result: [{ meta: { regularMarketPrice: 90, regularMarketTime: 1 } }] } }) }));

const { recordTapeSamples } = await import('../lib/market/tape');
const row = (p: Partial<TapeRow> = {}) => ({ symbol: 'SNDKc', onchainMidUsd: 90, basisBp: 20, cashStale: false, multiplierRead: true, depthUsd: 500_000, ...p }) as TapeRow;

describe('the samples saved every 5 minutes', () => {
  beforeEach(() => vi.clearAllMocks());
  it('saves the price and the gap', async () => {
    await recordTapeSamples([row()], 1);
    expect(sample).toHaveBeenCalledWith('SNDKc', 20, 1, 500_000);
    expect(price).toHaveBeenCalledWith('SNDKc', 90, 1);
  });
  it('saves neither when shares per token was not read: both would be out by the size of a split', async () => {
    await recordTapeSamples([row({ onchainMidUsd: 720, basisBp: 70_000, multiplierRead: false })], 1);
    expect(sample).toHaveBeenCalledWith('SNDKc', null, 1, 500_000);
    expect(price).toHaveBeenCalledWith('SNDKc', null, 1);
  });
});

describe('Basis Tilt and a stock whose shares per token can’t be read', () => {
  it('plans nothing, so nothing is published or saved', async () => {
    const strategy = vi.fn();
    vi.doMock('../lib/baskets/glider', () => ({ getStrategy: strategy, publishStrategyVersion: vi.fn() }));
    const { planTiltUpdate } = await import('../lib/baskets/update');
    const tape = (rows: object[]) => ({ rows, fetchedAt: 1, session: { state: 'open' } }) as never;
    await expect(planTiltUpdate('s', tape([row({ multiplierRead: false })]))).rejects.toThrow('shares per token not read for SNDKc');
    expect(strategy).not.toHaveBeenCalled();
    // A tracked stock outside the basket doesn't stop it: the run goes on to its weights.
    await expect(planTiltUpdate('s', tape([row({ symbol: 'PLTRc', multiplierRead: false })]))).rejects.not.toThrow('shares per token');
  });
});

describe('a stock whose shares per token can’t be read', () => {
  const snd = async () => {
    vi.resetModules(); // the tape is kept for 20 seconds
    fx.checked = [];
    return (await (await import('../lib/market/tape')).getTape()).rows.find((r) => r.symbol === 'SNDKc')!;
  };
  beforeEach(() => Object.assign(fx, { shares: null, usdc: BigInt(500_000e6) }));

  it('shows its price a share when they are read', async () => {
    fx.shares = BigInt(8e18);
    const r = await snd();
    expect(r.onchainMidUsd).toBeCloseTo(90, 3);
    expect(r.tokenUsd).toBeCloseTo(720, 2);
    expect(Math.abs(r.basisBp!)).toBeLessThan(1);
    expect(fx.checked.length).toBeGreaterThan(0);
  });
  it('has no price or gap, instead of eight times its price, and keeps its depth', async () => {
    const r = await snd();
    expect([r.onchainMidUsd, r.basisBp, r.noMarket]).toEqual([null, null, false]);
    expect(r.depthUsd).toBeCloseTo(1_220_000, -2);
    expect(r.tokenUsd).toBeCloseTo(720, 2); // a token's own price is still right: Portfolio's values and the loan line use it
    expect(fx.checked).toEqual([]); // the assumed 1.0 is not saved or messaged as a real change
  });
  it('still counts as no market when its pool is empty', async () => {
    fx.usdc = BigInt(100e6);
    const r = await snd();
    expect([r.noMarket, r.tokenUsd]).toEqual([true, null]);
  });
  it('gets no estimate from the calculators either', async () => {
    const { getBuyQuoter } = await import('../lib/market/lotQuote');
    const { getStock } = await import('../lib/stocks/tokens');
    vi.spyOn(await import('../lib/market/quote'), 'getCachedPoolState').mockResolvedValue({ multiplierRead: false } as never);
    await expect(getBuyQuoter(getStock('SNDKc')!)).rejects.toThrow('shares per token not read');
  });
});
