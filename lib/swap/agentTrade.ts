// An agent's own trade (owner, 2026-12-03): /api/v1/x402/trade builds a checked swap for the wallet that paid for the
// call, and the agent's wallet signs and sends it itself. Afterbook still never holds funds, keys or signs: it returns
// transactions (an exact approval when the allowance is short, then the swap), built by buildSwap and refused unless
// checkSwapCalldata passes, exactly as the site's panels get them. What is added for agents:
//  - like the site's browser, the quote must be within 1% of what the stock's own pool would pay (poolFillProblem);
//  - the wallet is the payer of the x402 payment (read from the payment the facilitator verified), never a parameter,
//    so a trade can only be built for, and only pay, the wallet that asked and declared its eligibility;
//  - its balance and allowance are read first, and the calls are dry-run on Base as that wallet: a trade that would
//    revert is refused (not charged) instead of handed over;
//  - the Builder Code is inside each transaction's data (the agent sends the raw call; nothing appends it later),
//    so /api/swap/log can verify and count the trade from its hash, like the site's.
import 'server-only';
import { concat, encodeFunctionData, erc20Abi, getAddress, isAddress, type Hex } from 'viem';
import { decodePaymentSignatureHeader } from '@x402/core/http';
import { getClient, readPoolState } from '../market/quote';
import { getLiquidityDistribution } from '../market/depth';
import { poolFillProblem } from './swapFloor';
import { BUILDER_CODE_SUFFIX } from '../wallet/builderCode';
import { dryRunVerdict } from './dryRun';
import { buildSwap } from './swapBuild';
import { KYBER_ROUTER, SwapError, tokensFor, type SwapRequest, type SwapTx } from './swap';

export const BASE_CHAIN_ID = 8453;

/** The verified x402 payment's payer and nonce, or null. The handler runs only after the facilitator verified this
 *  exact header (withX402 reads only PAYMENT-SIGNATURE). The form is picked the way the exact-scheme facilitator picks
 *  it (`permit2Authorization` when that key is there, else `authorization`), and a payload carrying both is refused:
 *  reading the other one could name a wallet that never paid (real-money review, 2026-12-03). */
export function paymentOf(headers: Headers): { payer: `0x${string}`; nonce: string } | null {
  const raw = headers.get('payment-signature');
  if (!raw) return null;
  try {
    const p = decodePaymentSignatureHeader(raw) as { payload?: Record<string, unknown> };
    const payload = p.payload;
    if (!payload || typeof payload !== 'object') return null;
    const hasPermit2 = 'permit2Authorization' in payload;
    if (hasPermit2 && 'authorization' in payload) return null;
    const auth = (hasPermit2 ? payload.permit2Authorization : payload.authorization) as { from?: unknown; nonce?: unknown } | undefined;
    const from = auth?.from;
    if (typeof from !== 'string' || !isAddress(from)) return null;
    const nonce = auth?.nonce;
    return { payer: getAddress(from), nonce: typeof nonce === 'string' || typeof nonce === 'number' ? String(nonce) : '' };
  } catch {
    return null;
  }
}

/** Just the payer (see paymentOf). */
export const payerOf = (headers: Headers): `0x${string}` | null => paymentOf(headers)?.payer ?? null;


export interface AgentTx {
  step: 'approve' | 'swap';
  to: `0x${string}`;
  data: Hex;
  value: '0';
  chainId: typeof BASE_CHAIN_ID;
}

const withCode = (data: Hex): Hex => concat([data, BUILDER_CODE_SUFFIX]);

/** Builds the trade for `account`: refuses (SwapError, a 4xx, not charged) when the wallet holds too little, or the
 *  dry run on Base says the calls would revert. A dry run the node can't do doesn't block, as on the site. */
export async function buildAgentTrade(req: SwapRequest, account: `0x${string}`): Promise<{ swap: SwapTx; transactions: AgentTx[] }> {
  const client = getClient();
  // The wallet first (two reads), so a trade it can't pay for never asks KyberSwap for a route.
  const token = tokensFor(req).tokenIn;
  const [balance, allowance] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account, KYBER_ROUTER] }),
  ]);
  if (balance < req.amountIn) {
    throw new SwapError(`the paying wallet ${account} holds less than this trade spends (${req.side === 'buy' ? 'USDC' : req.stock.symbol})`, 422);
  }
  const swap = await buildSwap(req, account);
  if (getAddress(swap.tokenIn) !== token) throw new SwapError('refused: the swap spends a different token');
  // The site's browser refuses a quote more than 1% worse than the stock's own pool would pay for this amount
  // (poolFillProblem, walked through the pool's real liquidity); here the server is the only check, so it runs it
  // itself, both sides, with a strict liquidity read. A read that fails refuses (real-money review, 2026-12-03).
  const pool = await readPoolState(req.stock, client)
    .then(async (state) => ({ state, dist: await getLiquidityDistribution(req.stock, state, client, true) }))
    .catch(() => null);
  if (!pool) throw new SwapError(`could not read ${req.stock.symbol}'s pool to check the quote; try again`, 503);
  const fill = poolFillProblem(swap, req.stock, pool.state, pool.dist);
  if (fill) throw new SwapError(`refused: ${fill}`, 422);
  const transactions: AgentTx[] = [];
  if (allowance < req.amountIn) {
    // Exact, and only for the router, like the site: never unlimited.
    const approve = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [KYBER_ROUTER, req.amountIn] });
    transactions.push({ step: 'approve', to: token, data: withCode(approve), value: '0', chainId: BASE_CHAIN_ID });
  }
  transactions.push({ step: 'swap', to: KYBER_ROUTER, data: withCode(swap.data), value: '0', chainId: BASE_CHAIN_ID });

  const verdict = await client
    .simulateCalls({ account, calls: transactions.map((t) => ({ to: t.to, data: t.data })) })
    .then((r) => dryRunVerdict({ results: r.results }))
    .catch((error: unknown) => dryRunVerdict({ error }));
  if (verdict === 'reverts') throw new SwapError('the trade would revert on Base as built (the pool moved, or the wallet can’t send it); nothing to sign, try again', 422);
  return { swap, transactions };
}
