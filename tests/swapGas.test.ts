// The gas limit the site sends a plain wallet's swap with (swapGasLimit, 2026-12-07) and agent trades return
// (gasLimitFor): twice the higher of the dry run's gasUsed and KyberSwap's estimate for the route, plus 30k (2x since
// 2026-12-12; 1.5x before), capped at 3M on the site, and left to the wallet when there is no measurement or too little
// ETH for the higher limit.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { approvalGasLimitFor, gasLimitFor, MAX_SWAP_GAS, routeGasOf, swapGasLimit } from '../lib/swap/dryRun';
import { gasLimitFor as agentGasLimitFor } from '../lib/swap/agentTrade';

const gwei = (n: number) => BigInt(Math.round(n * 1e9));
const eth = (n: number) => BigInt(Math.round(n * 1e18));
const g = (n: number) => BigInt(n);

describe('gasLimitFor', () => {
  it('twice the dry run plus 30k, the same formula for the site and agent trades', () => {
    expect(gasLimitFor(g(1_000_000))).toBe(g(2_030_000));
    expect(agentGasLimitFor).toBe(gasLimitFor);
  });

  it("KyberSwap's estimate is a floor, never a ceiling", () => {
    expect(gasLimitFor(g(500_000), g(800_000))).toBe(g(1_630_000));
    expect(gasLimitFor(g(800_000), g(500_000))).toBe(g(1_630_000));
    expect(gasLimitFor(g(800_000), undefined)).toBe(g(1_630_000));
  });

  it('covers the NVDAc agent buy that reverted on 2026-12-12', () => {
    // Measured 733,449 at build (block 69518928); two seconds later the same calldata used 1,029,575 and needed a
    // limit of about 1.25M (it ran out at 1,200,000 and went through at 1,250,000). 1.5x + 30k gave 1,130,173.
    expect((g(733_449) * g(15)) / g(10) + g(30_000)).toBe(g(1_130_173));
    expect(gasLimitFor(g(733_449))).toBeGreaterThan(g(1_250_000));
  });

  it('still covers the swaps that reverted on 2026-12-07 with the wallet’s own limit', () => {
    // SNDKc: the wallet sent 884k; the route reported 875k used and needed about 1.09M then.
    expect(swapGasLimit(g(874_829), eth(0.001), gwei(0.006))!).toBeGreaterThan(g(1_093_938));
    // GOOGLc's gas moved 280k to 354k on the same calldata within 40 seconds.
    expect(swapGasLimit(g(280_013), eth(0.001), gwei(0.006))!).toBeGreaterThan(g(354_496));
  });
});

describe('routeGasOf', () => {
  it("reads KyberSwap's decimal estimate and ignores anything odd", () => {
    expect(routeGasOf('581331')).toBe(g(581_331));
    expect(routeGasOf(undefined)).toBeUndefined();
    expect(routeGasOf('')).toBeUndefined();
    expect(routeGasOf('0')).toBeUndefined();
    expect(routeGasOf('0x8deb3')).toBeUndefined();
    expect(routeGasOf('-5')).toBeUndefined();
    expect(routeGasOf('581331.5')).toBeUndefined();
    expect(routeGasOf('3000001')).toBeUndefined(); // over the site's cap: never trusted to raise a limit that far
    expect(routeGasOf('999999999999')).toBeUndefined();
  });
});

describe('swapGasLimit', () => {
  it('pads the dry run, with the route estimate as a floor', () => {
    expect(swapGasLimit(g(1_000_000), eth(0.01), gwei(0.01))).toBe(g(2_030_000));
    expect(swapGasLimit(g(500_000), eth(0.01), gwei(0.01), g(800_000))).toBe(g(1_630_000));
  });

  it('never asks for more than 3M: a swap that would need more is left to the wallet, never clamped short', () => {
    expect(swapGasLimit(g(1_485_000), eth(1), gwei(0.01))).toBe(MAX_SWAP_GAS);
    expect(swapGasLimit(g(1_485_001), eth(1), gwei(0.01))).toBeUndefined();
    expect(swapGasLimit(g(500_000), eth(1), gwei(0.01), g(1_485_001))).toBeUndefined();
    expect(swapGasLimit(g(9_000_000), eth(1), gwei(0.01))).toBeUndefined();
  });

  it('leaves the limit to the wallet without a measurement (a route estimate alone is not enough)', () => {
    expect(swapGasLimit(undefined, eth(1), gwei(0.01), g(500_000))).toBeUndefined();
    expect(swapGasLimit(g(0), eth(1), gwei(0.01))).toBeUndefined();
    expect(swapGasLimit(g(500_000), undefined, gwei(0.01))).toBeUndefined();
    expect(swapGasLimit(g(500_000), eth(1), undefined)).toBeUndefined();
  });

  it('leaves the limit to the wallet when its ETH could not cover the higher limit at three times the max fee', () => {
    const fee = gwei(0.01);
    const need = g(2_030_000) * fee * g(3);
    expect(swapGasLimit(g(1_000_000), need, fee)).toBe(g(2_030_000));
    expect(swapGasLimit(g(1_000_000), need - g(1), fee)).toBeUndefined();
    expect(swapGasLimit(g(1_000_000), g(0), fee)).toBeUndefined();
  });
});

describe('approvalGasLimitFor', () => {
  it('an exact approval keeps 1.5x plus 30k (its gas is steady)', () => {
    expect(approvalGasLimitFor(g(55_907))).toBe(g(113_860));
  });
});

// The site's sendSwap is a hook (it needs a wallet), so its wiring is checked in the source: the swap it sends is
// measured with KyberSwap's estimate for that same route.
describe('site swap wiring', () => {
  const src = readFileSync(new URL('../app/components/swap/useSwapWallet.ts', import.meta.url), 'utf8');
  it('sendSwap passes the route estimate and the ETH value of the tx it sends into swapGas, and swapGas into swapGasLimit', () => {
    expect(src).toMatch(/const value = swapValueOf\(tx\);/);
    expect(src).toMatch(/await swapGas\(tx\.to, data, approvalBlock, routeGasOf\(tx\.quote\.routeGas\), value\)/);
    expect(src).toMatch(/sendTransactionAsync\(\{ to: tx\.to, data, value, chainId: base\.id/);
    // An ETH buy's own ETH is not there for gas: the balance check uses what is left after it.
    expect(src).toMatch(/swapGasLimit\(r\?\.status === 'success' \? r\.gasUsed : undefined, eth > value \? eth - value : BigInt\(0\), fees\.maxFeePerGas, routeGas\)/);
    expect(src).toMatch(/simulateCalls\(\{ account: address, calls: \[\{ to, data, value \}\] \}\)/);
  });
});
