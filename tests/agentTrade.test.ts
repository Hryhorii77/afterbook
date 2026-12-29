// An agent's own trade (/api/v1/x402/trade, 2026-12-03): built only for the wallet that paid, refused (a 4xx, not charged)
// when the plan says no, the wallet can't pay or the dry run reverts, an exact approval only when the allowance is short,
// and the Builder Code inside every transaction's data.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { concat, decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, parseAbi, type Hex, keccak256, size } from 'viem';
import { STOCKS } from '../lib/stocks/tokens';

const PAYER = getAddress('0x00000000000000000000000000000000000000a1');
const USDC_ADDR = getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
const NVDA_ADDR = getAddress(STOCKS.find((x) => x.symbol === 'NVDAc')!.tokenAddress);
const routerAbi = parseAbi([
  'struct SwapDescriptionV2 { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }',
  'function swapSimpleMode(address caller, SwapDescriptionV2 desc, bytes executorData, bytes clientData) returns (uint256, uint256)',
]);
function swapData(side: string, amount: bigint, account: string): Hex {
  const [src, dst] = side === 'buy' ? [USDC_ADDR, NVDA_ADDR] : [NVDA_ADDR, USDC_ADDR];
  return encodeFunctionData({ abi: routerAbi, functionName: 'swapSimpleMode', args: [account as `0x${string}`, { srcToken: src, dstToken: dst, srcReceivers: [], srcAmounts: [], feeReceivers: [], feeAmounts: [], dstReceiver: account as `0x${string}`, amount, minReturnAmount: BigInt(1), flags: BigInt(0), permit: '0x' }, '0x', '0x'] });
}
const fx = vi.hoisted(() => ({
  balance: BigInt(0),
  allowance: BigInt(0),
  sim: 'ok' as 'ok' | 'reverts' | 'unknown',
  simCalls: [] as { to: string; data: string }[],
  // The dry run as a block just after the deadline: a real swap fails there (checked live, 2026-12-04).
  lateSim: 'reverts' as 'ok' | 'reverts' | 'unknown' | 'allFail',
  lateTime: null as bigint | null,
  gasUsed: null as bigint[] | null,
  deadlines: [] as (number | undefined)[],
  remembered: [] as unknown[],
  verdict: 'buy' as 'buy' | 'wait',
  legUsd: 100,
  built: [] as { side: string; amountIn: bigint; account: string }[],
  fill: null as string | null,
  poolFails: false,
  kyberFails: false,
  // KyberSwap's own gas estimate for the route, on the quote (a floor for the swap's limit, 2026-12-12).
  routeGas: undefined as string | undefined,
  poolCostBp: 5,
  counts: new Map<string, number>(),
  sets: new Map<string, Set<string>>(),
  siteTokens: 0,
  walletOk: true,
  eth: BigInt(10) ** BigInt(18),
  code: undefined as string | undefined,
  declared: new Map<string, Record<string, number | string>>(),
  costBp: 5,
  depthUsd: 2_000_000,
  usdc: BigInt(0) as bigint,
  kyberOk: true,
  kyberCalls: 0,
  nonces: new Set<string>(),
  tapeFails: false,
  pending: [] as unknown[],
}));

vi.mock('server-only', () => ({}));
vi.mock('@x402/next', () => ({ withX402: (h: unknown) => h }));
vi.mock('../lib/server/x402Precheck', () => ({ withPrecheck: (_r: string, paid: unknown) => paid }));
vi.mock('../lib/server/x402', () => ({
  x402Configured: true,
  getX402Server: () => ({}),
  X402_PAYOUT_ADDRESS: '0x0000000000000000000000000000000000000001',
  X402_NETWORK: 'eip155:8453',
  X402_PRICE: '$0.02',
}));
vi.mock('../lib/share/siteUrl', () => ({ siteUrl: 'https://afterbook.app' }));
vi.mock('../lib/server/ratelimit', () => ({
  swapLimiter: { limit: async () => ({ success: true }) },
  agentTradeKyberLimiter: { limit: async () => (fx.siteTokens++, { success: fx.kyberOk }) },
  agentTradeWalletLimiter: { limit: async () => ({ success: fx.walletOk }) },
}));
vi.mock('../lib/server/readGuard', () => ({ limitRead: () => null }));
vi.mock('../lib/server/redis', () => {
  const bump = (k: string, n: number) => (fx.counts.set(k, (fx.counts.get(k) ?? 0) + n), fx.counts.get(k)!);
  return {
    redis: {
      set: async (k: string) => (fx.nonces.has(k) ? null : (fx.nonces.add(k), 'OK')),
      del: async (k: string) => void fx.nonces.delete(k),
      get: async (k: string) => fx.counts.get(k) ?? null,
      decr: async (k: string) => bump(k, -1),
      scard: async (k: string) => fx.sets.get(k)?.size ?? 0,
      pipeline: () => {
        // Each command runs at once, as one atomic step would, and exec returns their results in order.
        const out: unknown[] = [];
        const d = (k: string) => fx.declared.get(k) ?? (fx.declared.set(k, {}), fx.declared.get(k)!);
        const p = {
          incr: (k: string) => (out.push(bump(k, 1)), p),
          decr: (k: string) => (out.push(bump(k, -1)), p),
          get: (k: string) => (out.push(fx.counts.get(k) ?? null), p),
          sadd: (k: string, v: string) => (out.push((fx.sets.get(k) ?? (fx.sets.set(k, new Set()), fx.sets.get(k)!)).add(v).size), p),
          expire: () => (out.push(1), p),
          hsetnx: (k: string, f: string, v: number) => (out.push((d(k)[f] ??= v)), p),
          hset: (k: string, o: Record<string, number | string>) => (out.push(Object.assign(d(k), o)), p),
          hincrby: (k: string, f: string, n: number) => (out.push((d(k)[f] = Number(d(k)[f] ?? 0) + n)), p),
          exec: async () => out,
        };
        return p;
      },
    },
  };
});
vi.mock('../lib/market/depth', () => ({ getLiquidityDistribution: async () => ({}) }));
// The real stock's price for the answer's prices (2026-12-17): $99.90 a share, against the mock pool's $100. Offline.
vi.mock('../lib/market/tape', () => ({
  getTape: async () => (fx.tapeFails ? Promise.reject(new Error('yahoo down')) : { rows: [{ symbol: 'NVDAc', cashLastUsd: 99.9, cashPriceType: 'regular', cashStale: false }], session: { state: 'open' } }),
}));
vi.mock('../lib/swap/swapFloor', () => ({ poolFillProblem: () => fx.fill }));
// The pool's own fill at the mock's $100 a token, less fx.poolCostBp (the cost check before KyberSwap is asked).
vi.mock('../lib/market/swapSim', () => ({
  simulateBuy: (_s: unknown, _d: unknown, _st: unknown, usdcIn: number) => ({ sharesOut: (usdcIn / 100) * (1 - fx.poolCostBp / 10_000), exhaustedWindow: false }),
  simulateSell: (_s: unknown, _d: unknown, _st: unknown, sharesIn: number) => ({ usdcOut: sharesIn * 100 * (1 - fx.poolCostBp / 10_000), exhaustedWindow: false }),
}));
vi.mock('../lib/swap/swapLog', () => ({ rememberBuiltSwap: async (...a: unknown[]) => void fx.remembered.push(a) }));
vi.mock('../lib/swap/agentSwapIndex', () => ({ notePendingAgentSwap: async (p: unknown) => void fx.pending.push(p) }));
vi.mock('../lib/agent/runPlan', () => ({
  checkPlan: async () => ({
    legs: [
      fx.verdict === 'buy'
        ? { symbol: 'NVDAc', verdict: 'buy', usd: fx.legUsd, costBp: 5, gapBp: 3, reasons: ['ok'] }
        : { symbol: 'NVDAc', verdict: 'wait', gapBp: 120, decidedBy: 'The token trades 1.2% over the real stock.', reasons: ['The token trades 1.2% over the real stock.'] },
    ],
  }),
}));
const { SwapErr } = vi.hoisted(() => ({ SwapErr: class extends Error {} }));
vi.mock('../lib/swap/swapBuild', async () => {
  const { SwapError } = await import('../lib/swap/swap');
  Object.setPrototypeOf(SwapErr.prototype, SwapError.prototype);
  return {
  buildSwap: async (req: { side: string; amountIn: bigint; stock: { tokenAddress: string } }, account: string, opts?: { deadline?: number }) => {
    fx.kyberCalls++;
    fx.deadlines.push(opts?.deadline);
    if (fx.kyberFails) throw new SwapErr('KyberSwap answered 500');
    fx.built.push({ side: req.side, amountIn: req.amountIn, account });
    return {
      quote: {
        symbol: 'NVDAc', side: req.side, amountIn: req.amountIn.toString(),
        // At the mock pool's $100 a token, less fx.costBp: a buy's tokens (8 decimals) or a sell's USDC (6).
        amountOut: (req.side === 'buy'
          ? (req.amountIn * BigInt(100) * BigInt(10_000 - fx.costBp)) / BigInt(10_000) / BigInt(100)
          : (req.amountIn * BigInt(100) * BigInt(10_000 - fx.costBp)) / BigInt(10_000) / BigInt(100)
        ).toString(),
        amountInUsd: 100, amountOutUsd: 100, gasUsd: 0, feeBps: 0, venues: [],
        ...(fx.routeGas ? { routeGas: fx.routeGas } : {}),
      },
      to: '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5',
      data: swapData(req.side, req.amountIn, account),
      minAmountOut: '1',
      spender: '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5',
      tokenIn: req.side === 'buy' ? USDC_ADDR : getAddress(req.stock.tokenAddress),
    };
  },
};
});;
vi.mock('../lib/market/quote', () => ({
  MULTIPLIER_ONE: 10 ** 18,
  midPriceUsd: () => 100,
  poolDepth: () => ({ totalUsd: fx.depthUsd, usdcUsd: fx.depthUsd / 2, stockShares: fx.depthUsd / 200 }),
  readPoolState: async () => {
    if (fx.poolFails) throw new Error('rpc down');
    return { multiplier: BigInt(10) ** BigInt(18) };
  },
  getClient: () => ({
    readContract: async ({ functionName, address }: { functionName: string; address: string }) =>
      functionName === 'allowance' ? fx.allowance : getAddress(address) === USDC_ADDR && fx.usdc > BigInt(0) ? fx.usdc : fx.balance,
    getBalance: async () => fx.eth,
    getCode: async () => fx.code,
    getGasPrice: async () => BigInt(10_000_000), // 0.01 gwei: 1.5M gas = 0.000015 ETH
    simulateCalls: async ({ calls }: { calls: { to: string; data: string }[] }) => {
      fx.simCalls = calls;
      if (fx.sim === 'unknown') throw new Error('method not supported');
      return { results: calls.map((_, i) => ({ status: fx.sim === 'ok' ? 'success' : 'failure', ...(fx.gasUsed ? { gasUsed: fx.gasUsed[i] } : {}) })) };
    },
    simulateBlocks: async ({ blocks }: { blocks: { blockOverrides: { time: bigint }; calls: unknown[] }[] }) => {
      fx.lateTime = blocks[0].blockOverrides.time;
      if (fx.lateSim === 'unknown') throw new Error('method not supported');
      return [{ calls: blocks[0].calls.map((_, i, all) => ({ status: fx.lateSim === 'allFail' || (fx.lateSim === 'reverts' && i === all.length - 1) ? 'failure' : 'success' })) }];
    },
  }),
}));

import { GET } from '../app/api/v1/x402/trade/route';
import { payerOf } from '../lib/swap/agentTrade';
import { BUILDER_CODE_SUFFIX } from '../lib/wallet/builderCode';
import { KYBER_ROUTER } from '../lib/swap/swap';
import { encodePaymentSignatureHeader } from '@x402/core/http';

let nonce = 0;
const paid = (from: string | null = PAYER) =>
  from ? encodePaymentSignatureHeader({ x402Version: 2, payload: { signature: '0x', authorization: { from, to: '0x01', value: '20000', nonce: `0x${(++nonce).toString(16)}` } } } as never) : null;
const call = (query: string, from: string | null = PAYER, header?: string) => {
  const h = header ?? paid(from);
  return GET(new NextRequest(`https://afterbook.app/api/v1/x402/trade?${query}`, { headers: h ? { 'payment-signature': h } : {} }));
};

beforeEach(() => {
  Object.assign(fx, { balance: BigInt(10) ** BigInt(30), allowance: BigInt(0), sim: 'ok', simCalls: [], lateSim: 'reverts', lateTime: null, gasUsed: null, deadlines: [], remembered: [], verdict: 'buy', legUsd: 100, built: [], fill: null, poolFails: false, nonces: new Set(), costBp: 5, depthUsd: 2_000_000, usdc: BigInt(0), kyberOk: true, kyberCalls: 0, kyberFails: false, routeGas: undefined, poolCostBp: 5, counts: new Map(), sets: new Map(), siteTokens: 0, walletOk: true, eth: BigInt(10) ** BigInt(18), code: undefined, declared: new Map(), tapeFails: false, pending: [] });
});

describe('payerOf', () => {
  it('reads the EIP-3009 or Permit2 payer, and nothing from a bad header', () => {
    expect(payerOf(new Headers({ 'payment-signature': paid()! }))).toBe(PAYER);
    const permit2 = encodePaymentSignatureHeader({ x402Version: 2, payload: { permit2Authorization: { from: PAYER.toLowerCase() } } } as never);
    expect(payerOf(new Headers({ 'payment-signature': permit2 }))).toBe(PAYER);
    expect(payerOf(new Headers({ 'payment-signature': 'not base64!' }))).toBeNull();
    // Both forms: the facilitator verifies only Permit2's, so the other could name a wallet that never paid.
    const both = encodePaymentSignatureHeader({ x402Version: 2, payload: { permit2Authorization: { from: PAYER }, authorization: { from: '0x00000000000000000000000000000000000000b2' } } } as never);
    expect(payerOf(new Headers({ 'payment-signature': both }))).toBeNull();
    // Only the header withX402 verifies.
    expect(payerOf(new Headers({ 'x-payment': paid()! }))).toBeNull();
    expect(payerOf(new Headers())).toBeNull();
  });
});

describe('GET /api/v1/x402/trade (payment stubbed)', () => {
  it('a buy: the plan’s size, an exact approval for the router, then the swap, both with the Builder Code, for the payer', async () => {
    const res = await call('symbol=NVDAc&side=buy&usdcIn=250&notUsPerson=true');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.account).toBe(PAYER);
    expect(fx.built).toEqual([{ side: 'buy', amountIn: BigInt(100_000_000), account: PAYER }]); // the plan sized it to $100
    expect(body.transactions.map((t: { step: string }) => t.step)).toEqual(['approve', 'swap']);
    for (const t of body.transactions) {
      expect(t.data.toLowerCase().endsWith(BUILDER_CODE_SUFFIX.slice(2).toLowerCase())).toBe(true);
      expect([t.value, t.chainId]).toEqual(['0', 8453]);
      // dataLength: the data string's length, 0x included, even, so an agent can check its copy is whole (2026-12-12).
      expect(t.dataLength).toBe(t.data.length);
      expect(t.dataLength % 2).toBe(0);
      expect(t.byteLength).toBe(size(t.data));
      expect(t.dataHash).toBe(keccak256(t.data));
      expect(t.data).toMatch(/^0x[0-9a-fA-F]*$/);
    }
    // The dry run ran on exactly the data returned.
    expect(fx.simCalls.map((c) => c.data)).toEqual(body.transactions.map((t: { data: string }) => t.data));
    const approve = body.transactions[0];
    const decoded = decodeFunctionData({ abi: erc20Abi, data: approve.data.slice(0, approve.data.length - (BUILDER_CODE_SUFFIX.length - 2)) as Hex });
    expect(decoded.functionName).toBe('approve');
    expect(decoded.args).toEqual([KYBER_ROUTER, BigInt(100_000_000)]);
    expect(body.transactions[1]).toMatchObject({ to: KYBER_ROUTER, data: concat([swapData('buy', BigInt(100_000_000), PAYER), BUILDER_CODE_SUFFIX]) });
    // The summary is decoded from the returned data: what an agent checks before signing.
    expect(body.check).toMatchObject({
      router: KYBER_ROUTER,
      approval: { token: USDC_ADDR, spender: KYBER_ROUTER, amount: '100000000' },
      swap: { to: KYBER_ROUTER, tokenIn: USDC_ADDR, tokenOut: NVDA_ADDR, amountIn: '100000000', recipient: PAYER, minAmountOut: '1' },
    });
    expect(body.check.costBp).toBeCloseTo(5, 1);
    expect(fx.simCalls).toHaveLength(2);
    // Afterbook's own prices, in USD per share (2026-12-17): the fill at 5 bp over the pool's $100, so 15 bp over the
    // real stock's $99.90; priceImpactBp is the same number as check.costBp.
    expect(body.prices).toMatchObject({ unit: 'USD per share of the real stock', referencePriceUsd: 99.9, referenceType: 'regular', poolMidPriceUsd: 100 });
    expect(body.prices.executionPriceUsd).toBeCloseTo(100.05, 2);
    expect(body.prices.priceImpactBp).toBeCloseTo(body.check.costBp, 1);
    expect(body.prices.premiumBp).toBeCloseTo(15, 0);
    expect(fx.remembered).toEqual([[expect.anything(), PAYER, 'x402']]);
    // Noted for the chain indexer: the payer, the token the swap spends, and the swap's own deadline (2026-12-17).
    expect(fx.pending).toEqual([{ account: PAYER, tokenIn: USDC_ADDR, builtAtMs: expect.any(Number), deadlineMs: fx.deadlines[0]! * 1000 }]);
  });

  it('no approval when the allowance already covers it; a dry run the node can’t do doesn’t block', async () => {
    fx.allowance = BigInt(10) ** BigInt(12);
    fx.sim = 'unknown';
    const body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions.map((t: { step: string }) => t.step)).toEqual(['swap']);
  });

  it('a sell: exactly the tokens asked, no plan', async () => {
    const res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(200);
    expect(fx.built).toEqual([{ side: 'sell', amountIn: BigInt(50_000_000), account: PAYER }]); // stock tokens have 8 decimals
    expect((await res.json()).plan).toBeNull();
  });

  it('a buy without a real market is refused before KyberSwap; a sell there still builds', async () => {
    fx.depthUsd = 9_000;
    const res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/^No real market yet: NVDAc.*a sell is still checked as usual/);
    expect(fx.kyberCalls).toBe(0);
    expect((await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true')).status).toBe(200);
  });

  it('one build per payment; a quote over 1% worse than the stock’s own pool is refused', async () => {
    const h = paid()!;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, h)).status).toBe(200);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, h)).status).toBe(409);
    // A failure on our side frees the payment for a retry: the pool read fails (503), then the same header works.
    const again = paid()!;
    fx.poolFails = true;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, again)).status).toBe(503);
    fx.poolFails = false;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, again)).status).toBe(200);
    fx.fill = 'the quote is over 1% worse than NVDAc’s own pool would pay for this amount';
    const res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/^refused: the quote is over 1% worse/);
  });

  it('a buy keeps the $0.02 fee: an all-in buy is refused before KyberSwap; a sell needs the fee in USDC', async () => {
    fx.balance = BigInt(100_000_000); // exactly $100
    let res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/plus the \$0\.02 fee/);
    expect(fx.kyberCalls).toBe(0);
    fx.balance = BigInt(100_020_000);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).status).toBe(200);
    fx.balance = BigInt(10) ** BigInt(12);
    fx.usdc = BigInt(10_000); // a cent of USDC, under the fee
    res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(422);
  });

  it('the real quote is held to maxCostBp (plus 10 bp), sells too; a sell over 10% of the pool is refused before KyberSwap', async () => {
    fx.costBp = 45; // over the default 30 + 10
    let res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/cost about 45\.0 bp .*over your 30 bp limit/);
    expect((await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true')).status).toBe(422);
    expect((await call('symbol=NVDAc&side=sell&tokensIn=0.5&maxCostBp=50&notUsPerson=true')).status).toBe(200);
    fx.costBp = 5;
    fx.depthUsd = 400; // 10% is $40; 0.5 tokens at $100 is $50
    fx.kyberCalls = 0;
    res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/sells are limited to about \$40/);
    expect(fx.kyberCalls).toBe(0);
  });

  it('agent trades go down to $1 (owner, 2026-12-04): a $2 buy is sized by the plan at $2, and a $2 sell goes through', async () => {
    fx.legUsd = 2;
    let res = await call('symbol=SPCXc&side=buy&usdcIn=2&notUsPerson=true');
    expect(res.status).toBe(200);
    expect(fx.built.at(-1)).toMatchObject({ side: 'buy', amountIn: BigInt(2_000_000) });
    fx.legUsd = 1.15; // the plan's cent amount reaches the build exactly
    expect((await call('symbol=SPCXc&side=buy&usdcIn=1.15&notUsPerson=true')).status).toBe(200);
    expect(fx.built.at(-1)).toMatchObject({ amountIn: BigInt(1_150_000) });
    res = await call('symbol=NVDAc&side=sell&tokensIn=0.02&notUsPerson=true'); // $2 at $100
    expect(res.status).toBe(200);
  });

  it('cheap refusals never reach KyberSwap: a sell under $1 at the pool’s price, and a trade the pool alone fills over the cost limit', async () => {
    let res = await call('symbol=NVDAc&side=sell&tokensIn=0.00000001&maxCostBp=1&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/at least \$1 at/);
    fx.poolCostBp = 45;
    res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/pool would fill this sell at about 45\.0 bp/);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).status).toBe(422);
    expect(fx.kyberCalls).toBe(0);
  });

  it('a sell over $25k is refused before KyberSwap', async () => {
    fx.depthUsd = 10_000_000;
    const res = await call('symbol=NVDAc&side=sell&tokensIn=270&notUsPerson=true'); // $27,000 at $100
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/limited to \$25,000/);
    expect(fx.kyberCalls).toBe(0);
  });

  it('refusals and KyberSwap failures after a route count against the wallet: 5, then a 429 before KyberSwap; others unaffected', async () => {
    const hits = () => [...fx.counts.entries()].filter(([k]) => k.startsWith('agenttrade:fails:') && k.includes(PAYER.toLowerCase())).reduce((a, [, v]) => a + v, 0);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).status).toBe(200);
    expect(hits()).toBe(0); // a good build never counts
    fx.sim = 'reverts';
    for (let i = 0; i < 3; i++) expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).status).toBe(422);
    fx.sim = 'ok';
    fx.kyberFails = true;
    for (let i = 0; i < 2; i++) expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).status).toBe(502);
    fx.kyberFails = false;
    expect(hits()).toBe(5);
    const before = fx.kyberCalls;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).status).toBe(429);
    expect(fx.kyberCalls).toBe(before);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', getAddress('0x00000000000000000000000000000000000000c3'))).status).toBe(200);
  });

  it('parallel calls can’t all get past the cap: the failure is counted before KyberSwap is asked', async () => {
    fx.sim = 'reverts';
    const results = await Promise.all(Array.from({ length: 20 }, () => call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((x) => x === 422)).toHaveLength(5);
    expect(statuses.filter((x) => x === 429)).toHaveLength(15);
    expect(fx.kyberCalls).toBe(5);
  });

  it('a wallet over its 20 an hour never takes a site-wide slot (the wallet is checked first)', async () => {
    fx.walletOk = false;
    const res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(429);
    expect(fx.siteTokens).toBe(0);
    expect(fx.kyberCalls).toBe(0);
  });

  it('the circuit breaker: KyberSwap failing for 10 different wallets pauses builds; fewer don’t', async () => {
    fx.kyberFails = true;
    const w = (i: number) => getAddress(`0x${(0xd00 + i).toString(16).padStart(40, '0')}`);
    for (let i = 0; i < 9; i++) expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', w(i))).status).toBe(502);
    fx.kyberFails = false;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', w(20))).status).toBe(200); // 9 wallets: still open
    fx.kyberFails = true;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', w(9))).status).toBe(502);
    fx.kyberFails = false;
    const calls = fx.kyberCalls;
    const res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', w(21));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/paused for a few minutes/);
    expect(fx.kyberCalls).toBe(calls);
  });

  it('gas: a plain wallet without ETH for it is refused before KyberSwap; a contract wallet isn’t checked', async () => {
    fx.eth = BigInt(5_000_000_000_000); // 0.000005 ETH, under the 0.00003 needed (1.5M x 0.01 gwei x 2)
    const res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/too little ETH on Base for gas/);
    expect(fx.kyberCalls).toBe(0);
    // A smart wallet signing before it is deployed (ERC-6492 signature): no code yet, but a paymaster may pay.
    const undeployed = encodePaymentSignatureHeader({ x402Version: 2, payload: { signature: `0xabcd${'6492'.repeat(16)}`, authorization: { from: PAYER, to: '0x01', value: '20000', nonce: '0x6492' } } } as never);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, undeployed)).status).toBe(200);
    fx.code = '0x6080'; // a smart-contract wallet: a paymaster may pay
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).status).toBe(200);
  });

  it('each transaction carries a gas limit from the dry run (the swap: twice it plus 30k, KyberSwap’s estimate a floor; the approval: 1.5x plus 30k); the ETH check uses it; each build is logged without the wallet', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    // A two-pool route like the NVDAc buy of 2026-12-04 (536k mined): a fixed 500k would fail.
    fx.gasUsed = [BigInt(55_895), BigInt(700_000)];
    let body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions.map((t: { gas?: string }) => t.gas)).toEqual(['113842', '1430000']);
    const logged = String(info.mock.calls.at(-1)![1]);
    expect(logged).toContain('"dryRun":"ok"');
    expect(logged).toContain('"gasUsed":["55895","700000"]');
    expect(logged.toLowerCase()).not.toContain(PAYER.toLowerCase().slice(2));
    expect(logged).not.toContain('100000000');
    // Enough ETH for the 1.5M assumed before KyberSwap, not for these limits: refused after the dry run, nothing to sign.
    // 0.01 gwei x 1.5M x 2 = 30e12 wei; the limits need 0.01 gwei x 1,543,842 x 2 = ~30.9e12.
    fx.eth = BigInt(30_500_000_000_000);
    const res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/too little ETH on Base for this route's gas/);
    // A contract wallet isn't checked (a paymaster may pay), and still gets the limits.
    fx.code = '0x01';
    body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions[1].gas).toBe('1430000');
    // Already approved: one transaction, the swap, with its own limit (its gasUsed is the dry run's only call).
    fx.code = undefined;
    fx.eth = BigInt(10) ** BigInt(18);
    fx.allowance = BigInt(10) ** BigInt(30);
    fx.gasUsed = [BigInt(304_290)];
    body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions.map((t: { step: string; gas?: string }) => [t.step, t.gas])).toEqual([['swap', '638580']]);
    // KyberSwap's estimate above the dry run (the NVDAc buy of 2026-12-12 measured 733k and needed about 1.25M): the
    // swap's limit is twice the estimate plus 30k; below it, the dry run decides; garbage is ignored.
    fx.routeGas = '1029575';
    body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions[0].gas).toBe('2089150');
    fx.routeGas = '100000';
    body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions[0].gas).toBe('638580');
    fx.routeGas = '0xffffff';
    body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions[0].gas).toBe('638580');
    // With an approval: the estimate raises only the swap's limit; the approval keeps 1.5x its own gas plus 30k.
    fx.allowance = BigInt(0);
    fx.gasUsed = [BigInt(55_895), BigInt(733_449)];
    fx.routeGas = '1029575';
    body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions.map((t: { step: string; gas?: string }) => [t.step, t.gas])).toEqual([['approve', '113842'], ['swap', '2089150']]);
    fx.routeGas = undefined;
    fx.gasUsed = [BigInt(55_895), BigInt(700_000)];
    // No limits when the node couldn't dry-run it.
    fx.eth = BigInt(10) ** BigInt(18);
    fx.sim = 'unknown';
    body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    expect(body.transactions.every((t: { gas?: string }) => t.gas === undefined)).toBe(true);
    expect(String(info.mock.calls.at(-1)![1])).toContain('"dryRun":"unknown"');
    info.mockRestore();
  });

  it('validUntil is the swap’s onchain deadline (owner, 2026-12-04: two minutes), proved by a dry run just after it', async () => {
    let body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    const deadline = fx.deadlines.at(-1)!;
    expect(Date.parse(body.validUntil)).toBe(deadline * 1000);
    expect(deadline * 1000 - Date.now()).toBeGreaterThan(110_000);
    expect(fx.lateTime).toBe(BigInt(deadline + 1));
    // Proof is exactly the expiry: the approval goes through and the swap fails. A swap that still goes through (KyberSwap
    // left the deadline out, or the node ignored the time), or an approval that fails too, is refused and logged.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fx.lateSim = 'ok';
    let res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/could not confirm the swap expires/);
    fx.lateSim = 'allFail';
    res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(502);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[1][1])).toContain('"late":["failure","failure"]');
    // Swap only (the allowance covers it): the lone swap failing is the proof; the lone swap going through is refused.
    fx.allowance = BigInt(10) ** BigInt(30);
    fx.lateSim = 'reverts';
    const only = await (await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true')).json();
    expect(only.transactions.map((t: { step: string }) => t.step)).toEqual(['swap']);
    fx.lateSim = 'ok';
    res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(502);
    expect(String(warn.mock.calls[2][1])).toContain('"late":["success"]');
    fx.allowance = BigInt(0);
    warn.mockRestore();
    // A node that can't run the late dry run doesn't block, as for the first one.
    fx.lateSim = 'unknown';
    res = await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    expect(res.status).toBe(200);
    // Nor is it run when the first dry run couldn't be.
    fx.lateSim = 'ok';
    fx.sim = 'unknown';
    fx.lateTime = null;
    body = await (await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true')).json();
    expect(body.transactions).toBeDefined();
    expect(fx.lateTime).toBeNull();
  });

  it('records each wallet’s declaration on a built trade, and offers the trade until validUntil (two minutes)', async () => {
    const t0 = Date.now();
    const body = await (await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true')).json();
    const until = Date.parse(body.validUntil);
    expect(until - t0).toBeGreaterThanOrEqual(119_000);
    expect(until - t0).toBeLessThan(125_000);
    await call('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true');
    const rec = fx.declared.get(`agenttrade:declared:${PAYER.toLowerCase()}`)!;
    expect(rec.builds).toBe(2);
    expect(String(rec.version)).toMatch(/^2026-12-04: not a US person/);
    expect(Number(rec.firstAt)).toBeLessThanOrEqual(Number(rec.lastAt));
    // A refused call records nothing.
    fx.declared.clear();
    await call('symbol=NVDAc&side=buy&usdcIn=100');
    expect(fx.declared.size).toBe(0);
  });

  it('the site-wide KyberSwap cap; a payment that reached KyberSwap stays used even after a 5xx', async () => {
    fx.kyberOk = false;
    const h = paid()!;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, h)).status).toBe(503);
    fx.kyberOk = true;
    // Refused before KyberSwap was asked: the same payment works.
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, h)).status).toBe(200);
    fx.sim = 'reverts';
    const h2 = paid()!;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, h2)).status).toBe(422);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, h2)).status).toBe(409);
    // KyberSwap itself failing (502): its budget was spent, so the payment stays used.
    fx.sim = 'ok';
    fx.kyberFails = true;
    const h3 = paid()!;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, h3)).status).toBe(502);
    fx.kyberFails = false;
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', PAYER, h3)).status).toBe(409);
  });

  it('refuses, with a 4xx that isn’t charged: no declaration, no payer, a plan that says wait, too little in the wallet, a revert', async () => {
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100')).status).toBe(400);
    expect((await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true', null)).status).toBe(400);
    fx.verdict = 'wait';
    let res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/plan's checks say wait: The token trades 1\.2% over/);
    fx.verdict = 'buy';
    fx.balance = BigInt(1);
    res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(422);
    expect(fx.built).toEqual([]); // the wallet is read before KyberSwap is asked
    fx.balance = BigInt(10) ** BigInt(30);
    fx.sim = 'reverts';
    res = await call('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true');
    expect(res.status).toBe(422);
    expect((await res.json()).charged).toBe(false);
    expect(fx.remembered).toEqual([]);
    expect(fx.pending).toEqual([]);
    expect((await call('symbol=NVDAc&side=sell&tokensIn=0.123456789&notUsPerson=true')).status).toBe(400); // 9 decimals, the token has 8
  });
  it('a tape that cannot be read leaves prices without a reference; the paid build still answers', async () => {
    fx.tapeFails = true;
    const res = await call('symbol=NVDAc&side=buy&usdcIn=250&notUsPerson=true');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.prices).toMatchObject({ referencePriceUsd: null, premiumBp: null, poolMidPriceUsd: 100 });
    expect(body.prices.priceImpactBp).toBeCloseTo(body.check.costBp, 1);
  });
});
