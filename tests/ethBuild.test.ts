// The server half of ETH buys (lib/swap/swapBuild.ts with lib/swap/ethPay.ts): the caps on the ETH's dollar value, no
// fee with ETH, the exact transaction value from KyberSwap's build, and the quote's short ETH price cache; plus the
// gating in the build route and the panel, pinned by their source. KyberSwap, the feed, the pools and the env are mocked.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeFunctionData, getAddress, parseAbi } from 'viem';

const chain = vi.hoisted(() => ({ ethUsd: 1500, poolUsd: 1500, depth: 1_000_000, reads: 0 }));
vi.mock('../lib/market/quote', () => ({
  getCachedPoolState: vi.fn(async () => ({})),
  midPriceUsd: () => 1,
  poolDepth: vi.fn(() => ({ totalUsd: chain.depth, usdcUsd: 1_000_000, stockShares: 1_000_000 })),
  getClient: () => ({
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
      chain.reads += 1;
      // Base's sequencer: up for a day.
      if (address === '0xBCF85224fc0756B9Fa45aA7892530B47e10b6433') return [BigInt(1), BigInt(0), BigInt(Math.floor(Date.now() / 1000) - 86_400), BigInt(0), BigInt(1)];
      if (functionName === 'latestRoundData') return [BigInt(1), BigInt(Math.round(chain.ethUsd * 1e8)), BigInt(0), BigInt(Math.floor(Date.now() / 1000) - 30), BigInt(1)];
      return [BigInt(Math.round(Math.sqrt(chain.poolUsd / 1e12) * 2 ** 96)), 0, 0, 0, 0, 0, true];
    },
  }),
}));

const { parseSwapRequest, KYBER_ROUTER } = await import('../lib/swap/swap');
const { buildSwap, quoteSwap } = await import('../lib/swap/swapBuild');
const { NATIVE_ETH } = await import('../lib/swap/ethPay');
const { getStock } = await import('../lib/stocks/tokens');

const ME = getAddress('0x1111111111111111111111111111111111111111');
const NVDA = getStock('NVDAc')!;
const routerAbi = parseAbi([
  'struct SwapDescriptionV2 { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }',
  'struct SwapExecutionParams { address callTarget; address approveTarget; bytes targetData; SwapDescriptionV2 desc; bytes clientData; }',
  'function swap(SwapExecutionParams execution) payable returns (uint256, uint256)',
]);

/** KyberSwap: /routes priced at `kyberUsd` for the input; /route/build returns calldata for exactly that amount, sent with
 *  `value` (default: the amount). */
function mockKyber(kyberUsd: number, value?: (amount: string) => string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.includes('/route/build')) {
        const body = JSON.parse(init!.body!);
        const s = body.routeSummary;
        const data = encodeFunctionData({ abi: routerAbi, functionName: 'swap', args: [{ callTarget: ME, approveTarget: ME, targetData: '0x', clientData: '0x', desc: {
          srcToken: getAddress(s.tokenIn), dstToken: getAddress(s.tokenOut), srcReceivers: [], srcAmounts: [], feeReceivers: [], feeAmounts: [],
          dstReceiver: getAddress(body.recipient), amount: BigInt(s.amountIn), minReturnAmount: BigInt(995), flags: BigInt(0), permit: '0x' } }] });
        return Response.json({ code: 0, data: { amountIn: s.amountIn, amountOut: s.amountOut, data, routerAddress: KYBER_ROUTER, transactionValue: value ? value(s.amountIn) : getAddress(s.tokenIn) === NATIVE_ETH ? s.amountIn : '0' } });
      }
      const q = new URL(url).searchParams;
      return Response.json({ code: 0, data: { routerAddress: KYBER_ROUTER, routeSummary: {
        tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: q.get('amountIn'), amountOut: '1000',
        amountInUsd: String(kyberUsd), amountOutUsd: String(kyberUsd), gasUsd: '0.01', gas: '500000', route: [[{ exchange: 'aero-cl' }]] } } });
    }),
  );
}
const ethReq = (eth: number) => {
  const r = parseSwapRequest({ symbol: 'NVDAc', side: 'buy', amountIn: (BigInt(Math.round(eth * 1e6)) * BigInt(1e12)).toString(), payWith: 'ETH' });
  if (typeof r === 'string') throw new Error(r);
  return r;
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ETH_BUYS', '1');
  Object.assign(chain, { ethUsd: 1500, poolUsd: 1500, depth: 1_000_000, reads: 0 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('building an ETH buy', () => {
  it('quotes the ETH at Chainlink’s price and builds with exactly its value', async () => {
    mockKyber(150);
    const tx = await buildSwap(ethReq(0.1), ME);
    expect([tx.quote.payWith, tx.quote.ethUsd, tx.quote.amountInUsd, tx.tokenIn, tx.value]).toEqual(['ETH', 1500, 150, NATIVE_ETH, (BigInt(1e17)).toString()]);
  });
  it('refuses a build whose transaction value is not exactly the amount', async () => {
    mockKyber(150, () => '0');
    await expect(buildSwap(ethReq(0.1), ME)).rejects.toThrow(/ETH value does not match/);
    mockKyber(150, (a) => (BigInt(a) + BigInt(1)).toString());
    await expect(buildSwap(ethReq(0.1), ME)).rejects.toThrow(/ETH value does not match/);
  });
  it('caps on the higher of Chainlink’s value and KyberSwap’s: $25k', async () => {
    mockKyber(24_000); // KyberSwap says $24k, Chainlink 17 ETH x $1,500 = $25.5k
    await expect(quoteSwap(ethReq(17))).rejects.toThrow(/\$25,000/);
    mockKyber(26_000); // Chainlink $24k, KyberSwap $26k
    await expect(quoteSwap(ethReq(16))).rejects.toThrow(/\$25,000/);
  });
  it('caps at 10% of the stock’s pool, on the same value', async () => {
    chain.depth = 15_000;
    mockKyber(1_400);
    await expect(quoteSwap(ethReq(1.1))).rejects.toThrow(/limited to \$1,500/);
  });
  it('refuses while the feed and the pool disagree, with a 503 and no "try again" of its own', async () => {
    chain.poolUsd = 1600;
    mockKyber(150);
    const err = await buildSwap(ethReq(0.1), ME).catch((e) => e);
    expect([err.status, err.message]).toEqual([503, 'the ETH price feed and the market disagree right now']);
  });
  it('refuses ETH while Afterbook charges a fee', async () => {
    vi.stubEnv('SWAP_FEE_BPS', '20');
    vi.stubEnv('SWAP_FEE_RECIPIENT', '0x9b3F205E43dc9FcC1cc2Fe6d9dCD0357769A6Bae');
    mockKyber(150);
    await expect(quoteSwap(ethReq(0.1))).rejects.toThrow(/off while Afterbook charges a fee/);
  });
  it('the quote preview reuses a price read seconds ago; a build always reads afresh', async () => {
    mockKyber(150);
    await quoteSwap(ethReq(0.1));
    const afterFirst = chain.reads;
    await quoteSwap(ethReq(0.1));
    expect(chain.reads).toBe(afterFirst);
    await buildSwap(ethReq(0.1), ME);
    expect(chain.reads).toBe(afterFirst + 3);
  });
  it('a USDC buy is untouched: no ETH read, value 0', async () => {
    mockKyber(100);
    const r = parseSwapRequest({ symbol: 'NVDAc', side: 'buy', amountIn: '100000000' });
    if (typeof r === 'string') throw new Error(r);
    const tx = await buildSwap(r, ME);
    expect([tx.value, tx.quote.payWith, chain.reads]).toEqual(['0', undefined, 0]);
  });
});

describe('where ETH is offered (pinned by source)', () => {
  const route = readFileSync('app/api/swap/build/route.ts', 'utf8');
  const panel = readFileSync('app/components/swap/SwapPanel.tsx', 'utf8');
  it('the build route refuses ETH with any source but a plain stock buy, and gives ETH builds the short deadline', () => {
    expect(route).toMatch(/req\.payWith === 'ETH' && body\.source !== undefined && body\.source !== 'stock'/);
    expect(route).toMatch(/req\.payWith === 'ETH' \? \{ deadline: Math\.floor\(Date\.now\(\) \/ 1000\) \+ ETH_SWAP_DEADLINE_S \}/);
  });
  it('the panel offers ETH only on a plain stock buy: no rule, plan or plan-link budget or callbacks', () => {
    expect(panel).toMatch(/const ethAllowed = ethBuysEnabled\(\) && source === 'stock' && maxUsd == null && !onBuySent && !onBought && !onBuyStarted && !buyOnly;/);
    expect(panel).toMatch(/const payEth = ethAllowed && side === 'buy' && payWith === 'ETH';/);
  });
});
