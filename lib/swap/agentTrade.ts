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
import { concat, decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, isAddress, keccak256, type Hex } from 'viem';
import { decodePaymentSignatureHeader } from '@x402/core/http';
import { getClient, midPriceUsd, MULTIPLIER_ONE, poolDepth, readPoolState, type PoolState } from '../market/quote';
import { noMarketReason } from '../market/noMarket';
import { USDC, type CbStock } from '../stocks/tokens';
import { getLiquidityDistribution, type LiquidityDistribution } from '../market/depth';
import { simulateBuy, simulateSell } from '../market/swapSim';
import { PLAN_LIMITS } from '../agent/limits';
import { poolFillProblem } from './swapFloor';
import { BUILDER_CODE_SUFFIX } from '../wallet/builderCode';
import { approvalGasLimitFor, dryRunVerdict, gasLimitFor, routeGasOf } from './dryRun';
import { buildSwap } from './swapBuild';
import { decodeSwapDesc, KYBER_ROUTER, MAX_BUY_DEPTH_SHARE, MAX_SWAP_USD, SwapError, tokensFor, type SwapRequest, type SwapTx } from './swap';

export const BASE_CHAIN_ID = 8453;

/** The verified x402 payment's payer and nonce, or null. The handler runs only after the facilitator verified this
 *  exact header (withX402 reads only PAYMENT-SIGNATURE). The form is picked the way the exact-scheme facilitator picks
 *  it (`permit2Authorization` when that key is there, else `authorization`), and a payload carrying both is refused:
 *  reading the other one could name a wallet that never paid (real-money review, 2026-12-03). */
/** ERC-6492's magic suffix: a signature from a smart wallet that isn't deployed yet (it deploys with its first call). */
const ERC6492_SUFFIX = '6492649264926492649264926492649264926492649264926492649264926492';

export function paymentOf(headers: Headers): { payer: `0x${string}`; nonce: string; undeployed: boolean } | null {
  const raw = headers.get('payment-signature');
  if (!raw) return null;
  try {
    const p = decodePaymentSignatureHeader(raw) as { payload?: Record<string, unknown> };
    const sig = typeof p.payload?.signature === 'string' ? p.payload.signature.toLowerCase() : '';
    const payload = p.payload;
    if (!payload || typeof payload !== 'object') return null;
    const hasPermit2 = 'permit2Authorization' in payload;
    if (hasPermit2 && 'authorization' in payload) return null;
    const auth = (hasPermit2 ? payload.permit2Authorization : payload.authorization) as { from?: unknown; nonce?: unknown } | undefined;
    const from = auth?.from;
    if (typeof from !== 'string' || !isAddress(from)) return null;
    const nonce = auth?.nonce;
    return { payer: getAddress(from), nonce: typeof nonce === 'string' || typeof nonce === 'number' ? String(nonce) : '', undeployed: sig.endsWith(ERC6492_SUFFIX) };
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
  /** Integrity of `data` on its way to the agent's transaction tool (2026-12-12: an agent's copy of a swap's data came
   *  out one character short, odd-length, and couldn't be sent; Afterbook's own dry run of the same data had passed).
   *  All three come from the same coded string that is dry-run and returned. dataLength: the hex string's length in
   *  characters, "0x" included (always even); not bytes. */
  dataLength: number;
  /** The calldata's size in bytes, (dataLength - 2) / 2: what EVM tools call calldata length (msg.data.length). */
  byteLength: number;
  /** keccak256 of the calldata bytes: catches any changed character, not only a cut. */
  dataHash: Hex;
  value: '0';
  chainId: typeof BASE_CHAIN_ID;
  /** A gas limit to send it with (decimal): the server's dry run's figure plus room (gasLimitFor). Left out when the node
   *  couldn't dry-run it. A fixed limit is wrong: a route through two pools used 536k gas (2026-12-04). */
  gas?: string;
}

// gasLimitFor (twice the dry run's gasUsed or KyberSwap's estimate, whichever is higher, plus 30k) lives in dryRun.ts, shared with the site's swaps. The dry run
// batches the approval and the swap, which reads a little cheaper than two transactions (an SPCXc swap: 304k dry, 340k
// mined, 2026-12-04).
export { gasLimitFor };

const withCode = (data: Hex): Hex => concat([data, BUILDER_CODE_SUFFIX]);
const agentTx = (step: AgentTx['step'], to: `0x${string}`, data: Hex): AgentTx => {
  const coded = withCode(data);
  return { step, to, data: coded, dataLength: coded.length, byteLength: (coded.length - 2) / 2, dataHash: keccak256(coded), value: '0', chainId: BASE_CHAIN_ID };
};

/** What an agent should check before it signs, decoded from the very data returned (the site's browser re-checks every
 *  build; an agent has only this and AGENTS.md's recipe, review of #267). */
export interface TradeCheck {
  router: typeof KYBER_ROUTER;
  approval: { token: `0x${string}`; spender: `0x${string}`; amount: string } | null;
  swap: { to: `0x${string}`; tokenIn: `0x${string}`; tokenOut: `0x${string}`; amountIn: string; recipient: `0x${string}`; minAmountOut: string };
  /** What the quote costs against the pool's mid price, in bp (price impact plus the pool fee). */
  costBp: number;
}

export interface AgentTradeOptions {
  /** The most the quote may cost against the pool's mid, in bp; refused above this plus COST_BUFFER_BP. */
  maxCostBp: number;
  /** USDC (raw) the wallet must keep besides a buy's amount: the x402 fee, settled from it after this answer. */
  keepUsdcRaw: bigint;
  /** The payer signed as a smart wallet that isn't deployed yet (ERC-6492): it has no code yet, but its gas may be paid
   *  by a paymaster, so the ETH check is skipped as for a deployed one. */
  undeployedSmartWallet?: boolean;
  /** Called once, right before KyberSwap is asked for a route (the site-wide cap); may throw a SwapError. */
  beforeKyber: () => Promise<void>;
  /** How long the swap stays valid onchain, in seconds: its deadline is set this long after the moment KyberSwap is asked
   *  to build it (not from the request, so the pool reads and checks before don't eat into it) and returned. */
  validForS: number;
}

/** Gas assumed for an approval plus a router swap before KyberSwap is asked, so a wallet short of ETH is refused for
 *  free; checked again against the real limits after the dry run. 1.5M since 2026-12-12, when swap limits became twice
 *  the dry run (an approval's ~114k plus a 450k-1M swap's 0.93M-2.09M); 900k before (a two-pool swap used 536k mined,
 *  2026-12-04). Not higher on purpose: an approval plus a heavy swap (about 1.54M) can still be refused only after
 *  KyberSwap, but a higher figure would refuse, for free but wrongly, wallets that can pay for a light route. */
export const GAS_FOR_TRADE = BigInt(1_500_000);

/** Room between the plan's cost model and KyberSwap's real route (a route can split across venues). */
export const COST_BUFFER_BP = 10;
/** A sell is capped like a buy (MAX_BUY_DEPTH_SHARE of the live pool, at the pool's mid): the site shows a person the
 *  fill first, an agent gets only this (review of #267). */
export const MAX_SELL_DEPTH_SHARE = MAX_BUY_DEPTH_SHARE;

/** The quote's cost against the pool's mid price, in bp: what was lost to price impact and the pool fee. */
export function quoteCostBp(swap: Pick<SwapTx, 'quote'>, stock: CbStock, state: PoolState): number {
  const tokenUsd = midPriceUsd(state, stock) * (Number(state.multiplier) / MULTIPLIER_ONE); // USD per stock token
  const tokens = (raw: string) => Number(raw) / 10 ** stock.decimals;
  const usdc = (raw: string) => Number(raw) / 10 ** USDC.decimals;
  const q = swap.quote;
  const [paid, got] = q.side === 'buy' ? [usdc(q.amountIn), tokens(q.amountOut) * tokenUsd] : [tokens(q.amountIn) * tokenUsd, usdc(q.amountOut)];
  return paid > 0 ? Math.round((1 - got / paid) * 100_000) / 10 : Infinity;
}

/** What the stock's own pool alone would charge for this trade, in bp against its mid (the pool's real liquidity walked
 *  with its live fee, lib/market/swapSim.ts): the cost check run before KyberSwap is asked. KyberSwap may route better
 *  through other venues, rarely by much; Infinity when the pool can't fill it within its read window. */
export function poolSimCostBp(req: SwapRequest, state: PoolState, dist: LiquidityDistribution): number {
  return poolSimFill(req, state, dist).costBp;
}

/** poolSimCostBp with the simulated amount out (raw units of what comes out), null when the pool can't fill it. */
export function poolSimFill(req: SwapRequest, state: PoolState, dist: LiquidityDistribution): { amountOut: bigint | null; costBp: number } {
  const mult = Number(state.multiplier) / MULTIPLIER_ONE;
  const stock = req.stock;
  let out: number;
  if (req.side === 'buy') {
    const r = simulateBuy(state, dist, stock, Number(req.amountIn) / 10 ** USDC.decimals);
    if (r.exhaustedWindow) return { amountOut: null, costBp: Infinity };
    out = (r.sharesOut / mult) * 10 ** stock.decimals;
  } else {
    const r = simulateSell(state, dist, stock, (Number(req.amountIn) / 10 ** stock.decimals) * mult);
    if (r.exhaustedWindow) return { amountOut: null, costBp: Infinity };
    out = r.usdcOut * 10 ** USDC.decimals;
  }
  if (!Number.isFinite(out)) return { amountOut: null, costBp: Infinity };
  const amountOut = BigInt(Math.max(0, Math.floor(out)));
  return { amountOut, costBp: quoteCostBp({ quote: { side: req.side, amountIn: req.amountIn.toString(), amountOut: amountOut.toString() } as SwapTx['quote'] }, stock, state) };
}

/** The wallet's checks (balance with the x402 fee kept, the fee's USDC on a sell, ETH for gas on a plain wallet), with
 *  no KyberSwap call. Throws a SwapError (422) when the wallet can't pay; returns the router allowance it read. */
export async function agentWalletChecks(req: SwapRequest, account: `0x${string}`, opts: Pick<AgentTradeOptions, 'keepUsdcRaw' | 'undeployedSmartWallet'>, client = getClient()): Promise<{ allowance: bigint; ethWei: bigint; code: Hex | undefined; gasPrice: bigint }> {
  const token = tokensFor(req).tokenIn;
  const usdc = getAddress(USDC.address);
  const [balance, allowance, usdcBalance] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account, KYBER_ROUTER] }),
    token === usdc ? null : client.readContract({ address: usdc, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
  ]);
  // The x402 fee is settled from the payer's USDC after this answer, before the agent sends anything: an all-in buy
  // would pass every check here and then revert (review of #267).
  const keep = token === usdc ? opts.keepUsdcRaw : BigInt(0);
  if (balance < req.amountIn + keep) {
    throw new SwapError(
      req.side === 'buy'
        ? `the paying wallet ${account} needs the buy's USDC plus the $${(Number(opts.keepUsdcRaw) / 1e6).toFixed(2)} fee for this call`
        : `the paying wallet ${account} holds less ${req.stock.symbol} than this sell spends`,
      422,
    );
  }
  if (usdcBalance != null && usdcBalance < opts.keepUsdcRaw) throw new SwapError(`the paying wallet ${account} needs $${(Number(opts.keepUsdcRaw) / 1e6).toFixed(2)} of USDC for this call's fee`, 422);
  // Gas (owner, 2026-12-04): a plain wallet with too little ETH couldn't send what it is given. A smart-contract wallet,
  // deployed or signing as one that isn't yet (ERC-6492), is not checked: a paymaster may pay. Twice the L2 estimate, as
  // room for Base's L1 data fee (review of #267).
  const [ethWei, code, gasPrice] = await Promise.all([client.getBalance({ address: account }), client.getCode({ address: account }), client.getGasPrice()]);
  const needWei = gasPrice * GAS_FOR_TRADE * BigInt(2);
  if (!code && !opts.undeployedSmartWallet && ethWei < needWei) {
    throw new SwapError(`the paying wallet ${account} has too little ETH on Base for gas (about ${(Number(needWei) / 1e18).toFixed(6)} ETH needed)`, 422);
  }
  return { allowance, ethWei, code, gasPrice };
}

/** The pool's checks, read strictly, with no KyberSwap call: the $1 minimum and the $25k cap at the pool's price, the
 *  stock's own pool's simulated fill within maxCostBp (+COST_BUFFER_BP), and a sell's 10%-of-depth cap. Throws a
 *  SwapError (422, or 503 when the pool can't be read); returns the pool read and the simulated fill. */
export async function agentPoolChecks(req: SwapRequest, maxCostBp: number, client = getClient()): Promise<{ state: PoolState; dist: LiquidityDistribution; sim: { amountOut: bigint | null; costBp: number } }> {
  // The pool, read strictly before KyberSwap is asked: the sell cap needs it, and the fill check after the build.
  const pool = await readPoolState(req.stock, client)
    .then(async (state) => ({ state, dist: await getLiquidityDistribution(req.stock, state, client, true) }))
    .catch(() => null);
  if (!pool) throw new SwapError(`could not read ${req.stock.symbol}'s pool to check the trade; try again`, 503);
  // A stock with no real market can't be bought (getRoute refuses it too, but only after the payment and KyberSwap's
  // budget were counted). Sells are never touched by it.
  if (req.side === 'buy') {
    const reason = await noMarketReason(req.stock, pool.state);
    if (reason) throw new SwapError(`${reason}, so it can't be bought here; a sell is still checked as usual, against what the pool can pay`, 422);
  }
  // Before KyberSwap is asked (re-review of #267: a free refusal after it spends the shared budget, and enough of them
  // could fill the site-wide hour): a trade worth under the route's $1 minimum, and a trade the stock's own pool would
  // already fill over the cost limit, are refused here from the pool read alone.
  const tokenUsd = midPriceUsd(pool.state, req.stock) * (Number(pool.state.multiplier) / MULTIPLIER_ONE);
  const valueUsd = req.side === 'buy' ? Number(req.amountIn) / 10 ** USDC.decimals : (Number(req.amountIn) / 10 ** req.stock.decimals) * tokenUsd;
  // $1 for agent trades (owner, 2026-12-04; the site's and plans' $10 stays). Dust below it never reaches KyberSwap.
  if (!(valueUsd >= PLAN_LIMITS.agentTradeMinUsd)) throw new SwapError(`a trade must be worth at least $${PLAN_LIMITS.agentTradeMinUsd} at the pool's price`, 422);
  // The build's own $25k cap, here too, so an oversized sell is refused before KyberSwap is asked (third review of #267).
  if (valueUsd > MAX_SWAP_USD) throw new SwapError(`swaps are limited to $${MAX_SWAP_USD.toLocaleString('en-US')} each`, 422);
  const sim = poolSimFill(req, pool.state, pool.dist);
  if (!(sim.costBp <= maxCostBp + COST_BUFFER_BP)) {
    throw new SwapError(
      Number.isFinite(sim.costBp)
        ? `refused: ${req.stock.symbol}'s pool would fill this ${req.side} at about ${sim.costBp.toFixed(1)} bp against its price, over your ${maxCostBp} bp limit; try a smaller amount or a higher maxCostBp`
        : `refused: that is more than ${req.stock.symbol}'s pool can fill within 25% of its price; try a smaller amount`,
      422,
    );
  }
  if (req.side === 'sell') {
    const sellUsd = (Number(req.amountIn) / 10 ** req.stock.decimals) * midPriceUsd(pool.state, req.stock) * (Number(pool.state.multiplier) / MULTIPLIER_ONE);
    const depth = poolDepth(pool.state, req.stock).totalUsd;
    if (!(depth > 0) || sellUsd > depth * MAX_SELL_DEPTH_SHARE) {
      throw new SwapError(
        depth > 0
          ? `${req.stock.symbol} sells are limited to about $${Math.floor(depth * MAX_SELL_DEPTH_SHARE).toLocaleString('en-US')} here: ${MAX_SELL_DEPTH_SHARE * 100}% of its pool's liquidity`
          : `could not read ${req.stock.symbol}'s pool depth; try again`,
        depth > 0 ? 422 : 503,
      );
    }
  }
  return { ...pool, sim };
}

/** Builds the trade for `account`. Refuses (SwapError, 400 or more, not charged) when the wallet holds too little (a buy
 *  keeps the x402 fee too), a sell is over 10% of the pool, the quote is over 1% worse than the stock's own pool would
 *  pay or costs more than `maxCostBp`, or the dry run on Base says the calls would revert. A dry run the node can't do
 *  doesn't block, as on the site. */
export async function buildAgentTrade(req: SwapRequest, account: `0x${string}`, opts: AgentTradeOptions): Promise<{ swap: SwapTx; transactions: AgentTx[]; check: TradeCheck; deadline: number; poolState: PoolState }> {
  const client = getClient();
  // The wallet first (two reads), so a trade it can't pay for never asks KyberSwap for a route; then the pool.
  const token = tokensFor(req).tokenIn;
  const { allowance, ethWei, code, gasPrice } = await agentWalletChecks(req, account, opts, client);
  const pool = await agentPoolChecks(req, opts.maxCostBp, client);

  await opts.beforeKyber();
  const deadline = Math.floor(Date.now() / 1000) + opts.validForS;
  const swap = await buildSwap(req, account, { deadline });
  if (getAddress(swap.tokenIn) !== token) throw new SwapError('refused: the swap spends a different token');
  // The site's browser refuses a quote more than 1% worse than the stock's own pool would pay for this amount
  // (poolFillProblem, walked through the pool's real liquidity); here the server is the only check, so it runs it itself,
  // both sides (real-money review, 2026-12-03). Then the agent's own cost limit, against the real quote: the plan sized a
  // buy with its model, and a sell had no cost check at all (review of #267).
  const fill = poolFillProblem(swap, req.stock, pool.state, pool.dist);
  if (fill) throw new SwapError(`refused: ${fill}`, 422);
  const costBp = quoteCostBp(swap, req.stock, pool.state);
  if (!(costBp <= opts.maxCostBp + COST_BUFFER_BP)) {
    throw new SwapError(`refused: this ${req.side} would cost about ${costBp.toFixed(1)} bp against the pool's price, over your ${opts.maxCostBp} bp limit; try a smaller amount or a higher maxCostBp`, 422);
  }

  const transactions: AgentTx[] = [];
  if (allowance < req.amountIn) {
    // Exact, and only for the router, like the site: never unlimited.
    const approve = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [KYBER_ROUTER, req.amountIn] });
    transactions.push(agentTx('approve', token, approve));
  }
  transactions.push(agentTx('swap', KYBER_ROUTER, swap.data));

  const dry = await client
    .simulateCalls({ account, calls: transactions.map((t) => ({ to: t.to, data: t.data })) })
    .then((r) => ({ verdict: dryRunVerdict({ results: r.results }), gasUsed: r.results.map((x) => x.gasUsed) }))
    .catch((error: unknown) => ({ verdict: dryRunVerdict({ error }), gasUsed: [] as bigint[] }));
  const verdict = dry.verdict;
  // What each build did, for the next "why did it fail?" (2026-12-04): no wallet, amount or calldata.
  const logBuild = (late: string[] | null) =>
    console.info('[agentTrade] built', JSON.stringify({ symbol: req.stock.symbol, side: req.side, calls: transactions.map((t) => t.step), dryRun: verdict, gasUsed: dry.gasUsed.map(String), late, venues: swap.quote.venues }));
  if (verdict === 'reverts') {
    logBuild(null);
    throw new SwapError('the trade would revert on Base as built (the pool moved, or the wallet can’t send it); nothing to sign, try again', 422);
  }
  if (verdict === 'ok' && dry.gasUsed.length === transactions.length && dry.gasUsed.every((g) => typeof g === 'bigint' && g > BigInt(0))) {
    // The swap: twice the higher of its dry run and KyberSwap's own estimate for the route, plus 30k (2026-12-12). No
    // cap: a limit is never cut short (that is the revert this avoids), and leaving it out would hand the agent back to
    // its own estimate; only gas used is paid, and the ETH check below uses these limits. The approval: 1.5x + 30k.
    const limits = dry.gasUsed.map((g, i) => (transactions[i].step === 'swap' ? gasLimitFor(g, routeGasOf(swap.quote.routeGas)) : approvalGasLimitFor(g)));
    transactions.forEach((t, i) => (t.gas = limits[i].toString()));
    // The real need, now that it is known (the check above assumed GAS_FOR_TRADE): a plain wallet must hold the gas for
    // these limits, twice for Base's L1 fee, as above.
    const realNeedWei = gasPrice * limits.reduce((a, b) => a + b, BigInt(0)) * BigInt(2);
    if (!code && !opts.undeployedSmartWallet && ethWei < realNeedWei) {
      logBuild(null);
      throw new SwapError(`the paying wallet ${account} has too little ETH on Base for this route's gas (about ${(Number(realNeedWei) / 1e18).toFixed(6)} ETH needed)`, 422);
    }
  }
  // The deadline is inside KyberSwap's packed executor data, which we don't decode: prove it instead. The same calls, as
  // a block just after the deadline, must show exactly the expiry: every call before the swap (the approval) goes
  // through and the swap fails (owner, 2026-12-04: validUntil is enforced onchain). Only when the dry run above passed;
  // a node that can't simulate doesn't block, as above. Anything else (the swap still goes through, or an approval
  // fails) is refused and logged: a node ignoring the time override or a route without the deadline would refuse every
  // agent trade, and the log says which.
  if (verdict === 'ok') {
    const late = await client
      .simulateBlocks({ blocks: [{ blockOverrides: { time: BigInt(deadline + 1) }, calls: transactions.map((t) => ({ account, to: t.to, data: t.data })) }] })
      .then((b) => b[0]?.calls.map((c) => c.status) ?? [])
      // An error doesn't say which call failed: treated as a node that can't simulate.
      .catch(() => [] as string[]);
    const expired = late.length === transactions.length && late.at(-1) === 'failure' && late.slice(0, -1).every((s) => s === 'success');
    logBuild(late);
    if (late.length > 0 && !expired) {
      console.warn('[agentTrade] deadline not proved', JSON.stringify({ symbol: req.stock.symbol, side: req.side, late, calls: transactions.map((t) => t.step) }));
      throw new SwapError('could not confirm the swap expires at validUntil (its deadline); nothing to sign, try again', 502);
    }
  }
  if (verdict !== 'ok') logBuild(null);
  return { swap, transactions, check: tradeCheck(transactions, costBp), deadline, poolState: pool.state };
}

/** The summary, decoded back from the returned transactions themselves (not from what was meant to be built). */
export function tradeCheck(transactions: AgentTx[], costBp: number): TradeCheck {
  const strip = (d: Hex) => d.slice(0, d.length - (BUILDER_CODE_SUFFIX.length - 2)) as Hex;
  const a = transactions.find((t) => t.step === 'approve');
  let approval: TradeCheck['approval'] = null;
  if (a) {
    const d = decodeFunctionData({ abi: erc20Abi, data: strip(a.data) });
    if (d.functionName !== 'approve') throw new SwapError('refused: the approval does not decode');
    approval = { token: getAddress(a.to), spender: getAddress(d.args[0]), amount: d.args[1].toString() };
  }
  const s = transactions.find((t) => t.step === 'swap')!;
  const desc = decodeSwapDesc(strip(s.data));
  if (!desc) throw new SwapError('refused: the swap does not decode');
  return {
    router: KYBER_ROUTER,
    approval,
    swap: { to: getAddress(s.to), tokenIn: desc.srcToken, tokenOut: desc.dstToken, amountIn: desc.amountIn.toString(), recipient: desc.recipient, minAmountOut: desc.minReturn.toString() },
    costBp,
  };
}
