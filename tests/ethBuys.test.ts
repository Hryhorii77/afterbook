// Buying a stock with native ETH (lib/swap/ethPay.ts, 2026-12-13): the price checks, Max's reserve, the request, and
// every place a transaction's ETH value or an approval could slip in (the server's check, the browser's floor and caps,
// the one-signature batch). Each tamper case changes one thing.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { concat, encodeFunctionData, erc20Abi, getAddress, parseAbi, type Hex } from 'viem';
import {
  ETH_USD_FEED,
  ethAfterReserve,
  ethGasReserve,
  ethToUsd,
  ethUsdFrom,
  MAX_ETH_PRICE_GAP_BPS,
  MAX_FEED_AGE_S,
  MIN_ETH_RESERVE_WEI,
  NATIVE_ETH,
  readEthUsd,
  SEQUENCER_GRACE_S,
  SEQUENCER_UPTIME_FEED,
  WETH_USDC_POOL,
} from '../lib/swap/ethPay';
import { checkSwapCalldata, decodeSwapCall, KYBER_ROUTER, parseSwapRequest, swapValueOf, tokensFor, type SwapRequest, type SwapTx } from '../lib/swap/swap';
import { ethCapProblem, poolFillProblem, signedFloorProblem } from '../lib/swap/swapFloor';
import { basketBatchCalls, basketBatchProblem, ethBuyBatchCalls, isBasketBatchCall } from '../lib/swap/basketBatch';
import { BUILDER_CODE_SUFFIX } from '../lib/wallet/builderCode';
import { getStock, USDC } from '../lib/stocks/tokens';
import type { PoolState } from '../lib/market/quote';

const routerAbi = parseAbi([
  'struct SwapDescriptionV2 { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }',
  'struct SwapExecutionParams { address callTarget; address approveTarget; bytes targetData; SwapDescriptionV2 desc; bytes clientData; }',
  'function swap(SwapExecutionParams execution) payable returns (uint256, uint256)',
]);
const ME = getAddress('0x1111111111111111111111111111111111111111');
const EXEC = getAddress('0x2222222222222222222222222222222222222222');
const NVDA = getStock('NVDAc')!;
const WEI = BigInt(50_000_000_000_000_000); // 0.05 ETH
const OUT = BigInt(57_709_348);
const MIN = (OUT * BigInt(9_950)) / BigInt(10_000);

const swapData = (o: { src?: `0x${string}`; amount?: bigint; min?: bigint; to?: `0x${string}`; srcAmounts?: bigint[] } = {}) =>
  encodeFunctionData({
    abi: routerAbi,
    functionName: 'swap',
    args: [{ callTarget: EXEC, approveTarget: EXEC, targetData: '0x', clientData: '0x', desc: {
      srcToken: o.src ?? NATIVE_ETH, dstToken: getAddress(NVDA.tokenAddress), srcReceivers: [], srcAmounts: o.srcAmounts ?? [], feeReceivers: [], feeAmounts: [],
      dstReceiver: o.to ?? ME, amount: o.amount ?? WEI, minReturnAmount: o.min ?? MIN, flags: BigInt(512), permit: '0x',
    } }],
  }) as Hex;
const ethTx = (over: Partial<SwapTx> = {}, data: Hex = swapData()): SwapTx => ({
  quote: { symbol: 'NVDAc', side: 'buy', amountIn: WEI.toString(), amountOut: OUT.toString(), amountInUsd: 73.9, amountOutUsd: 73.9, gasUsd: 0, feeBps: 0, venues: [], payWith: 'ETH', ethUsd: 1478 },
  to: KYBER_ROUTER,
  data,
  minAmountOut: MIN.toString(),
  spender: KYBER_ROUTER,
  tokenIn: NATIVE_ETH,
  value: WEI.toString(),
  ...over,
});

afterEach(() => vi.unstubAllEnvs());

// sqrtPriceX96 for USDC per WETH = p (token0 WETH 18 dp, token1 USDC 6 dp): sqrt(p / 1e12) * 2^96.
const sqrtFor = (p: number) => BigInt(Math.round(Math.sqrt(p / 1e12) * 2 ** 96));
const NOW = 1_800_000_000;
/** Base's sequencer up for a day. */
const SEQ_UP = { answer: BigInt(0), startedAt: BigInt(NOW - 86_400) };

describe('ethUsdFrom: Chainlink, cross-checked with the WETH/USDC pool', () => {
  const feed = (usd: number, age = 60) => ({ roundId: BigInt(7), answer: BigInt(Math.round(usd * 1e8)), updatedAt: BigInt(NOW - age), answeredInRound: BigInt(7) });
  it('returns the feed price when the pool agrees', () => {
    expect(ethUsdFrom(feed(1478.34), sqrtFor(1478.21), NOW, SEQ_UP)).toEqual({ price: 1478.34 });
    // Just inside the limit.
    expect('price' in ethUsdFrom(feed(1500), sqrtFor(1500 * (1 + (MAX_ETH_PRICE_GAP_BPS - 1) / 10_000)), NOW, SEQ_UP)).toBe(true);
  });
  it('refuses when the two disagree by more than 0.5%, either way', () => {
    expect(ethUsdFrom(feed(1500), sqrtFor(1510), NOW, SEQ_UP)).toEqual({ problem: expect.stringMatching(/disagree/) });
    expect(ethUsdFrom(feed(1500), sqrtFor(1490), NOW, SEQ_UP)).toEqual({ problem: expect.stringMatching(/disagree/) });
  });
  it('refuses a stale, future, zero or negative feed answer, and a pool with no price', () => {
    expect(ethUsdFrom(feed(1500, MAX_FEED_AGE_S + 1), sqrtFor(1500), NOW, SEQ_UP)).toEqual({ problem: expect.stringMatching(/out of date/) });
    expect(ethUsdFrom(feed(1500, -120), sqrtFor(1500), NOW, SEQ_UP)).toEqual({ problem: expect.stringMatching(/out of date/) });
    expect(ethUsdFrom({ ...feed(1500), answer: BigInt(0) }, sqrtFor(1500), NOW, SEQ_UP)).toEqual({ problem: expect.stringMatching(/no price/) });
    expect(ethUsdFrom({ ...feed(1500), answer: BigInt(-1) }, sqrtFor(1500), NOW, SEQ_UP)).toEqual({ problem: expect.stringMatching(/no price/) });
    expect(ethUsdFrom(feed(1500), BigInt(0), NOW, SEQ_UP)).toEqual({ problem: expect.stringMatching(/could not be read/) });
  });
  it('refuses an answer carried over from an earlier round', () => {
    expect(ethUsdFrom({ ...feed(1500), answeredInRound: BigInt(6) }, sqrtFor(1500), NOW, SEQ_UP)).toEqual({ problem: expect.stringMatching(/out of date/) });
  });
  it('refuses while Base’s sequencer is down, or for an hour after it comes back', () => {
    const ok = feed(1500);
    expect(ethUsdFrom(ok, sqrtFor(1500), NOW, { answer: BigInt(1), startedAt: BigInt(NOW - 86_400) })).toEqual({ problem: expect.stringMatching(/sequencer is down/) });
    expect(ethUsdFrom(ok, sqrtFor(1500), NOW, { answer: BigInt(0), startedAt: BigInt(NOW - SEQUENCER_GRACE_S + 1) })).toEqual({ problem: expect.stringMatching(/restarted recently/) });
    expect(ethUsdFrom(ok, sqrtFor(1500), NOW, { answer: BigInt(0), startedAt: BigInt(0) })).toEqual({ problem: expect.stringMatching(/restarted recently/) });
    expect(ethUsdFrom(ok, sqrtFor(1500), NOW, { answer: BigInt(0), startedAt: BigInt(NOW - SEQUENCER_GRACE_S) })).toEqual({ price: 1500 });
  });
  it('readEthUsd reads exactly the pinned feed and pool, and throws the reason to refuse', async () => {
    const calls: string[] = [];
    const client = (pool: number) => ({
      readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
        calls.push(`${address}:${functionName}`);
        if (address === SEQUENCER_UPTIME_FEED) return [BigInt(1), BigInt(0), BigInt(NOW - 86_400), BigInt(NOW - 86_400), BigInt(1)];
        if (address === ETH_USD_FEED) return [BigInt(1), BigInt(150_000_000_000), BigInt(0), BigInt(NOW - 10), BigInt(1)];
        if (address === WETH_USDC_POOL) return [sqrtFor(pool), 0, 0, 0, 0, 0, true];
        throw new Error('unexpected read');
      },
    });
    expect(await readEthUsd(client(1500.5), NOW)).toBe(1500);
    expect(calls.sort()).toEqual([`${ETH_USD_FEED}:latestRoundData`, `${SEQUENCER_UPTIME_FEED}:latestRoundData`, `${WETH_USDC_POOL}:slot0`].sort());
    await expect(readEthUsd(client(1600), NOW)).rejects.toThrow(/disagree/);
  });
});

describe("Max's ETH reserve for the network fee", () => {
  it('never goes under the floor, even with no fee read', () => {
    expect(ethGasReserve(undefined, undefined, undefined)).toBe(MIN_ETH_RESERVE_WEI);
    // Base today: 7 Mwei max fee, a 2M-gas limit, 25 Gwei of L1 bound: far under the floor.
    expect(ethGasReserve(BigInt(2_000_000), BigInt(7_000_000), BigInt(25_000_000_000))).toBe(MIN_ETH_RESERVE_WEI);
  });
  it('grows with fees: the gas limit at 3x the max fee, plus twice the L1 fee', () => {
    const limit = BigInt(2_000_000), fee = BigInt(1_000_000_000), l1 = BigInt(10_000_000_000_000);
    expect(ethGasReserve(limit, fee, l1)).toBe(limit * fee * BigInt(3) + l1 * BigInt(2));
    // No route yet: plans for 1.5M gas.
    expect(ethGasReserve(undefined, fee, BigInt(0))).toBe(BigInt(1_500_000) * fee * BigInt(3));
  });
  it('Max spends the balance less the reserve, never below zero', () => {
    expect(ethAfterReserve(WEI, MIN_ETH_RESERVE_WEI)).toBe(WEI - MIN_ETH_RESERVE_WEI);
    expect(ethAfterReserve(BigInt(100), MIN_ETH_RESERVE_WEI)).toBe(BigInt(0));
  });
});

describe('the request', () => {
  const ask = (o: Record<string, unknown> = {}) => parseSwapRequest({ symbol: 'NVDAc', side: 'buy', amountIn: WEI.toString(), payWith: 'ETH', ...o });
  it('refuses ETH while the switch is off (the default)', () => {
    expect(ask()).toMatch(/not available/);
    vi.stubEnv('NEXT_PUBLIC_ETH_BUYS', '0');
    expect(ask()).toMatch(/not available/);
  });
  it('with the switch on: a buy only, and only "ETH" or "USDC"', () => {
    vi.stubEnv('NEXT_PUBLIC_ETH_BUYS', '1');
    const req = ask() as SwapRequest;
    expect(req.payWith).toBe('ETH');
    expect(tokensFor(req)).toEqual({ tokenIn: NATIVE_ETH, tokenOut: getAddress(NVDA.tokenAddress) });
    expect(ask({ side: 'sell' })).toMatch(/only buys/);
    expect(ask({ payWith: 'WETH' })).toMatch(/USDC or ETH/);
    expect(ask({ payWith: 'eth' })).toMatch(/USDC or ETH/);
    expect((ask({ payWith: 'USDC' }) as SwapRequest).payWith).toBeUndefined();
  });
});

describe('checkSwapCalldata: the ETH value', () => {
  const req = (): SwapRequest => {
    vi.stubEnv('NEXT_PUBLIC_ETH_BUYS', '1');
    return parseSwapRequest({ symbol: 'NVDAc', side: 'buy', amountIn: WEI.toString(), payWith: 'ETH' }) as SwapRequest;
  };
  it('accepts exactly the amount spent as the value', () => {
    expect(checkSwapCalldata(req(), ME, null, swapData(), OUT, WEI)).toBe(MIN);
  });
  it.each([
    ['no value', BigInt(0)],
    ['one wei short', WEI - BigInt(1)],
    ['one wei more', WEI + BigInt(1)],
    ['doubled', WEI * BigInt(2)],
  ])('refuses %s', (_, value) => {
    expect(() => checkSwapCalldata(req(), ME, null, swapData(), OUT, value)).toThrow(/ETH value/);
  });
  it('refuses calldata paying with USDC for an ETH request, and ETH calldata for a USDC request', () => {
    expect(() => checkSwapCalldata(req(), ME, null, swapData({ src: getAddress(USDC.address) }), OUT, WEI)).toThrow(/input token/);
    const usdcReq = parseSwapRequest({ symbol: 'NVDAc', side: 'buy', amountIn: WEI.toString() }) as SwapRequest;
    expect(() => checkSwapCalldata(usdcReq, ME, null, swapData(), OUT, BigInt(0))).toThrow(/input token/);
  });
  it('refuses any ETH value on a USDC swap', () => {
    const usdcReq = parseSwapRequest({ symbol: 'NVDAc', side: 'buy', amountIn: WEI.toString() }) as SwapRequest;
    expect(() => checkSwapCalldata(usdcReq, ME, null, swapData({ src: getAddress(USDC.address) }), OUT, BigInt(1))).toThrow(/ETH value/);
  });
});

describe('swapValueOf: what the wallet sends', () => {
  it('is the swap’s own amount for an ETH buy, and zero for a USDC swap', () => {
    expect(swapValueOf(ethTx())).toBe(WEI);
    expect(swapValueOf(ethTx({ value: '0', tokenIn: getAddress(USDC.address) }, swapData({ src: getAddress(USDC.address) })))).toBe(BigInt(0));
    expect(swapValueOf(ethTx({ value: undefined, tokenIn: getAddress(USDC.address) }, swapData({ src: getAddress(USDC.address) })))).toBe(BigInt(0));
  });
  it('refuses a value other than the amount, a card for another amount, or ETH with a USDC swap', () => {
    expect(() => swapValueOf(ethTx({ value: (WEI + BigInt(1)).toString() }))).toThrow(/different amount of ETH/);
    expect(() => swapValueOf(ethTx({ value: '0' }))).toThrow(/different amount of ETH/);
    expect(() => swapValueOf({ ...ethTx(), quote: { ...ethTx().quote, amountIn: '1' } })).toThrow(/different amount of ETH/);
    expect(() => swapValueOf(ethTx({ value: '5' }, swapData({ src: getAddress(USDC.address) })))).toThrow(/doesn’t spend/);
  });
});

describe("the browser's floor: signedFloorProblem", () => {
  const asked = { amountIn: WEI.toString(), account: ME, slippageBps: 50, tokenIn: NATIVE_ETH, tokenOut: getAddress(NVDA.tokenAddress) };
  it('accepts a checked ETH buy', () => {
    expect(signedFloorProblem(ethTx(), asked)).toBeNull();
  });
  it('refuses a value that differs from the amount, or a missing value', () => {
    expect(signedFloorProblem(ethTx({ value: (WEI * BigInt(2)).toString() }), asked)).toMatch(/different amount of ETH/);
    expect(signedFloorProblem(ethTx({ value: undefined }), asked)).toMatch(/different amount of ETH/);
  });
  it('refuses a USDC swap carrying ETH, and an ETH buy when USDC was asked', () => {
    const usdcAsked = { ...asked, tokenIn: getAddress(USDC.address) };
    expect(signedFloorProblem(ethTx({ tokenIn: getAddress(USDC.address), value: '1' }, swapData({ src: getAddress(USDC.address) })), usdcAsked)).toMatch(/different amount of ETH/);
    expect(signedFloorProblem(ethTx(), usdcAsked)).toMatch(/different token/);
  });
});

describe("the browser's price and size checks for an ETH buy", () => {
  // A flat-ish fake pool: poolFillProblem needs ethUsd for an ETH buy and checks it like the same buy in USDC.
  const state = { usdcReserveRaw: BigInt(1_000_000e6), stockReserveRaw: BigInt(0), multiplier: BigInt(1e18), sqrtPriceX96: BigInt(2) ** BigInt(96) } as unknown as PoolState;
  it('refuses to price-check an ETH buy without an ETH price read in the browser', () => {
    expect(poolFillProblem(ethTx(), NVDA, state, {} as never)).toMatch(/ETH price/);
    expect(poolFillProblem(ethTx(), NVDA, state, {} as never, 0)).toMatch(/ETH price/);
  });
  it('caps: $25,000 and 10% of the pool, at the browser’s own ETH price', () => {
    const big = (eth: number) => ethTx({ quote: { ...ethTx().quote, amountIn: (BigInt(Math.round(eth * 1e6)) * BigInt(1e12)).toString() } });
    // Pool depth here is the $1M of USDC (no stock side): 10% is $100k, so the $25k cap is the one that binds.
    expect(ethCapProblem(big(10), NVDA, state, 1500)).toBeNull();
    expect(ethCapProblem(big(17), NVDA, state, 1500)).toMatch(/\$25,000/);
    const thin = { ...state, usdcReserveRaw: BigInt(100_000e6) } as PoolState;
    expect(ethCapProblem(big(10), NVDA, thin, 1500)).toMatch(/10% of its pool/);
    expect(ethCapProblem(big(1), NVDA, state, 0)).toMatch(/ETH price/);
  });
  it('values ETH at the price given', () => {
    expect(ethToUsd(WEI, 1478)).toBeCloseTo(73.9, 6);
  });
});

describe('one-signature batch: an ETH buy goes alone, with exactly its ETH and no approval', () => {
  const swapCall = { to: KYBER_ROUTER, data: concat([swapData(), BUILDER_CODE_SUFFIX]), value: WEI };
  const usdcApproval = { to: getAddress(USDC.address), data: concat([encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [KYBER_ROUTER, WEI] }), BUILDER_CODE_SUFFIX]), value: BigInt(0) };
  it('builds one call: the swap with its value and the Builder Code, no approval', () => {
    expect(ethBuyBatchCalls(ethTx())).toEqual([swapCall]);
    expect(basketBatchProblem([swapCall], ME)).toBeNull();
  });
  it('refuses an approval slipped in, before or after', () => {
    expect(basketBatchProblem([usdcApproval, swapCall], ME)).toMatch(/approval|ETH buy batched/);
    expect(basketBatchProblem([swapCall, usdcApproval], ME)).toMatch(/approval|ETH buy batched/);
  });
  it('refuses another swap beside it', () => {
    const usdcSwap = { to: KYBER_ROUTER, data: concat([swapData({ src: getAddress(USDC.address), amount: BigInt(10e6) }), BUILDER_CODE_SUFFIX]), value: BigInt(0) };
    const usdcSwapApproval = { ...usdcApproval, data: concat([encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [KYBER_ROUTER, BigInt(10e6)] }), BUILDER_CODE_SUFFIX]) };
    expect(basketBatchProblem([swapCall, usdcSwapApproval, usdcSwap], ME)).toMatch(/ETH buy batched/);
  });
  it('refuses a changed value, ETH on a USDC swap, ETH to anything but the router, and a swap paying someone else', () => {
    expect(basketBatchProblem([{ ...swapCall, value: WEI + BigInt(1) }], ME)).toBe('unexpected contract');
    expect(basketBatchProblem([{ ...swapCall, value: BigInt(0) }], ME)).toMatch(/different amount of ETH/);
    const usdcSwap = { to: KYBER_ROUTER, data: concat([swapData({ src: getAddress(USDC.address) }), BUILDER_CODE_SUFFIX]), value: WEI };
    expect(basketBatchProblem([usdcSwap], ME)).toBe('unexpected contract');
    expect(isBasketBatchCall({ ...usdcApproval, value: BigInt(1) })).toBe(false);
    expect(basketBatchProblem([{ ...swapCall, data: concat([swapData({ to: EXEC }), BUILDER_CODE_SUFFIX]) }], ME)).toMatch(/someone else/);
  });
  it('the builders refuse the wrong kind of trade: a USDC basket can’t carry an ETH buy, nor ETH a USDC one', () => {
    expect(() => basketBatchCalls([ethTx()], false)).toThrow(/pays in USDC/);
    expect(() => ethBuyBatchCalls(ethTx({ tokenIn: getAddress(USDC.address) }))).toThrow(/not a buy paid with ETH/);
    expect(() => ethBuyBatchCalls(ethTx({ value: '1' }))).toThrow(/different amount of ETH/);
    expect(() => ethBuyBatchCalls({ ...ethTx(), minAmountOut: '1' })).toThrow(/minimum/);
  });
});

describe('decodeSwapCall: a mined ETH buy', () => {
  it('reads as a buy of the stock, paid with ETH; ETH out is never one of ours', () => {
    const d = decodeSwapCall(swapData());
    expect(d && [d.stock.symbol, d.side, d.payWith, d.amountIn]).toEqual(['NVDAc', 'buy', 'ETH', WEI]);
    expect(decodeSwapCall(swapData({ src: getAddress(USDC.address) }))?.payWith).toBeUndefined();
  });
});
