import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TapeRow } from '../lib/market/tape';

const sample = vi.fn();
const price = vi.fn();
vi.mock('../lib/market/history', async (real) => ({ ...(await real<object>()), recordSample: (...a: unknown[]) => sample(...a) }));
vi.mock('../lib/market/volatility', async (real) => ({ ...(await real<object>()), recordPriceSample: (...a: unknown[]) => price(...a) }));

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
