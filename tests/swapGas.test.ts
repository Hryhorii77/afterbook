// The gas limit the site sends a plain wallet's swap with (swapGasLimit, 2026-12-07): the dry run's gasUsed plus 50%
// and 30k, capped at 3M, and left to the wallet when there is no measurement or too little ETH for the higher limit.
import { describe, expect, it } from 'vitest';
import { gasLimitFor, MAX_SWAP_GAS, swapGasLimit } from '../lib/swap/dryRun';
import { gasLimitFor as agentGasLimitFor } from '../lib/swap/agentTrade';

const gwei = (n: number) => BigInt(Math.round(n * 1e9));
const eth = (n: number) => BigInt(Math.round(n * 1e18));

describe('swapGasLimit', () => {
  it('pads the dry run: plus 50% and 30k, the same formula as agent trades', () => {
    expect(gasLimitFor(BigInt(1_000_000))).toBe(BigInt(1_530_000));
    expect(agentGasLimitFor).toBe(gasLimitFor);
    expect(swapGasLimit(BigInt(1_000_000), eth(0.01), gwei(0.01))).toBe(BigInt(1_530_000));
  });

  it('covers the swaps that reverted on 2026-12-07 with the wallet’s own limit', () => {
    // SNDKc: the wallet sent 884k; the route reported 875k used and needed about 1.09M then.
    const limit = swapGasLimit(BigInt(874_829), eth(0.001), gwei(0.006))!;
    expect(limit).toBeGreaterThan(BigInt(1_093_938));
    // GOOGLc's gas moved 280k to 354k on the same calldata within 40 seconds.
    expect(swapGasLimit(BigInt(280_013), eth(0.001), gwei(0.006))!).toBeGreaterThan(BigInt(354_496));
  });

  it('never asks for more than 3M: a swap that would need more is left to the wallet, never clamped short', () => {
    expect(swapGasLimit(BigInt(1_980_000), eth(1), gwei(0.01))).toBe(MAX_SWAP_GAS);
    expect(swapGasLimit(BigInt(1_980_001), eth(1), gwei(0.01))).toBeUndefined();
    expect(swapGasLimit(BigInt(9_000_000), eth(1), gwei(0.01))).toBeUndefined();
  });

  it('leaves the limit to the wallet without a measurement', () => {
    expect(swapGasLimit(undefined, eth(1), gwei(0.01))).toBeUndefined();
    expect(swapGasLimit(BigInt(0), eth(1), gwei(0.01))).toBeUndefined();
    expect(swapGasLimit(BigInt(500_000), undefined, gwei(0.01))).toBeUndefined();
    expect(swapGasLimit(BigInt(500_000), eth(1), undefined)).toBeUndefined();
  });

  it('leaves the limit to the wallet when its ETH could not cover the higher limit at three times the max fee', () => {
    const used = BigInt(1_000_000); // limit 1.53M
    const fee = gwei(0.01);
    const need = BigInt(1_530_000) * fee * BigInt(3);
    expect(swapGasLimit(used, need, fee)).toBe(BigInt(1_530_000));
    expect(swapGasLimit(used, need - BigInt(1), fee)).toBeUndefined();
    expect(swapGasLimit(used, BigInt(0), fee)).toBeUndefined();
  });
});
