// An agent's own trade (/api/v1/x402/trade, 2026-12-03): built only for the wallet that paid, refused (a 4xx, not charged)
// when the plan says no, the wallet can't pay or the dry run reverts, an exact approval only when the allowance is short,
// and the Builder Code inside every transaction's data.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { concat, decodeFunctionData, erc20Abi, getAddress, type Hex } from 'viem';

const PAYER = getAddress('0x00000000000000000000000000000000000000a1');
const fx = vi.hoisted(() => ({
  balance: BigInt(0),
  allowance: BigInt(0),
  sim: 'ok' as 'ok' | 'reverts' | 'unknown',
  simCalls: [] as { to: string; data: string }[],
  remembered: [] as unknown[],
  verdict: 'buy' as 'buy' | 'wait',
  legUsd: 100,
  built: [] as { side: string; amountIn: bigint; account: string }[],
  fill: null as string | null,
  poolFails: false,
  nonces: new Set<string>(),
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
vi.mock('../lib/server/ratelimit', () => ({ swapLimiter: { limit: async () => ({ success: true }) } }));
vi.mock('../lib/server/readGuard', () => ({ limitRead: () => null }));
vi.mock('../lib/server/redis', () => ({
  redis: { set: async (k: string) => (fx.nonces.has(k) ? null : (fx.nonces.add(k), 'OK')), del: async (k: string) => void fx.nonces.delete(k) },
}));
vi.mock('../lib/market/depth', () => ({ getLiquidityDistribution: async () => ({}) }));
vi.mock('../lib/swap/swapFloor', () => ({ poolFillProblem: () => fx.fill }));
vi.mock('../lib/swap/swapLog', () => ({ rememberBuiltSwap: async (...a: unknown[]) => void fx.remembered.push(a) }));
vi.mock('../lib/agent/runPlan', () => ({
  checkPlan: async () => ({
    legs: [
      fx.verdict === 'buy'
        ? { symbol: 'NVDAc', verdict: 'buy', usd: fx.legUsd, costBp: 5, gapBp: 3, reasons: ['ok'] }
        : { symbol: 'NVDAc', verdict: 'wait', gapBp: 120, decidedBy: 'The token trades 1.2% over the real stock.', reasons: ['The token trades 1.2% over the real stock.'] },
    ],
  }),
}));
vi.mock('../lib/swap/swapBuild', () => ({
  buildSwap: async (req: { side: string; amountIn: bigint; stock: { tokenAddress: string } }, account: string) => {
    fx.built.push({ side: req.side, amountIn: req.amountIn, account });
    return {
      quote: { symbol: 'NVDAc', side: req.side, amountIn: req.amountIn.toString(), amountOut: '1', amountInUsd: 100, amountOutUsd: 100, gasUsd: 0, feeBps: 0, venues: [] },
      to: '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5',
      data: '0xdeadbeef',
      minAmountOut: '1',
      spender: '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5',
      tokenIn: req.side === 'buy' ? getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913') : getAddress(req.stock.tokenAddress),
    };
  },
}));
vi.mock('../lib/market/quote', () => ({
  readPoolState: async () => {
    if (fx.poolFails) throw new Error('rpc down');
    return {};
  },
  getClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) => (functionName === 'balanceOf' ? fx.balance : fx.allowance),
    simulateCalls: async ({ calls }: { calls: { to: string; data: string }[] }) => {
      fx.simCalls = calls;
      if (fx.sim === 'unknown') throw new Error('method not supported');
      return { results: calls.map(() => ({ status: fx.sim === 'ok' ? 'success' : 'failure' })) };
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
  Object.assign(fx, { balance: BigInt(10) ** BigInt(30), allowance: BigInt(0), sim: 'ok', simCalls: [], remembered: [], verdict: 'buy', legUsd: 100, built: [], fill: null, poolFails: false, nonces: new Set() });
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
    }
    const approve = body.transactions[0];
    const decoded = decodeFunctionData({ abi: erc20Abi, data: approve.data.slice(0, approve.data.length - (BUILDER_CODE_SUFFIX.length - 2)) as Hex });
    expect(decoded.functionName).toBe('approve');
    expect(decoded.args).toEqual([KYBER_ROUTER, BigInt(100_000_000)]);
    expect(body.transactions[1]).toMatchObject({ to: KYBER_ROUTER, data: concat(['0xdeadbeef', BUILDER_CODE_SUFFIX]) });
    expect(fx.simCalls).toHaveLength(2);
    expect(fx.remembered).toEqual([[expect.anything(), PAYER, 'x402']]);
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
    expect((await call('symbol=NVDAc&side=sell&tokensIn=0.123456789&notUsPerson=true')).status).toBe(400); // 9 decimals, the token has 8
  });
});
