// The free trade check (2026-12-17, agents' feedback: 24 paid trade builds from one agent wallet, about half never
// signed): everything the paid trade route (/api/v1/x402/trade) checks before it asks KyberSwap for a route, for free,
// so an agent pays only when it wants the transactions. Served at GET /api/v1/trade-check and as the MCP tool
// check_trade. It reads; it never builds, signs or sends anything, never calls KyberSwap and needs no declaration.
// A pass is not a promise: the paid build still checks the real route (within 1% of the pool, maxCostBp against the
// real quote), dry-runs it on Base, and the price can move in between.
import { getAddress, isAddress, parseUnits } from 'viem';
import { getTape } from '../market/tape';
import { midPriceUsd, MULTIPLIER_ONE, type PoolState } from '../market/quote';
import { USDC } from '../stocks/tokens';
import { X402_PRICE } from '../server/x402Prices';
import { agentPoolChecks, agentWalletChecks } from './agentTrade';
import { readAgentTrade, type AgentTradePlan } from './agentTradeInput';
import { SwapError, type SwapRequest } from './swap';
import { tradePrices, type TradePrices } from './tradePrices';

/** The paid route's fee in raw USDC: a buy's wallet must keep it besides the amount. */
const TAPE_WAIT_MS = 2000;
const FEE_RAW = parseUnits(X402_PRICE.replace('$', ''), USDC.decimals);

/** Afterbook's prices for a trade (lib/swap/tradePrices.ts), with the real stock's price from the tape. A tape that
 *  can't be read leaves the reference empty; it never fails the answer. */
export async function pricesFor(req: SwapRequest, state: PoolState, amountOut: bigint | string, minAmountOut?: bigint | string | null): Promise<TradePrices | null> {
  // At most TAPE_WAIT_MS: a cold tape read (a sell has no plan to warm it) must not eat into a built swap's 2 minutes.
  const tape = getTape().then((t) => t.rows.find((r) => r.symbol === req.stock.symbol) ?? null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const row = await Promise.race([tape, new Promise<null>((ok) => (timer = setTimeout(() => ok(null), TAPE_WAIT_MS)))])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
  return tradePrices({
    stock: req.stock,
    side: req.side,
    amountIn: req.amountIn,
    amountOut,
    minAmountOut,
    poolMidPriceUsd: midPriceUsd(state, req.stock),
    sharesPerToken: Number(state.multiplier) / MULTIPLIER_ONE,
    reference: row ? { priceUsd: row.cashLastUsd, type: row.cashPriceType, stale: row.cashStale } : null,
  });
}

export interface TradeCheckAnswer {
  /** True when every check the paid route runs before KyberSwap passed. */
  pass: boolean;
  /** Why not, in the words the paid route would refuse with; null on a pass. */
  refusedBecause: string | null;
  /** The HTTP status the paid route would answer with this refusal (it would not be charged); 200 on a pass. */
  tradeStatus: number;
  symbol: string;
  side: 'buy' | 'sell';
  /** A buy: what the paid route would spend after the plan sized it (USDC, raw units and dollars). A sell: tokensIn. */
  amountIn: string | null;
  usdcIn: number | null;
  /** A buy's plan checks (verdict, size, reasons), as the paid route reports them. */
  plan: AgentTradePlan | null;
  /** The stock's own pool's simulated fill (KyberSwap usually routes at least as well); null when not reached. */
  estimate: { amountOut: string | null; costBp: number; prices: TradePrices | null } | null;
  /** Whether the wallet checks ran (balance with the fee kept, ETH for gas on a plain wallet): only when `account` is given. */
  walletChecked: boolean;
  /** What a pass does not cover. */
  notChecked: string[];
}

const NOT_CHECKED = [
  'the real KyberSwap route (the paid build must be within 1% of the pool and inside maxCostBp on the real quote)',
  'the dry run on Base',
  'price moves between this check and the paid build',
  "the paid route's rate limits (per wallet: 30 a minute, 20 builds an hour, 5 refusals after a route was built; site-wide KyberSwap limits): a 429 or 503 there is not charged",
  'with account: a smart wallet not deployed yet (paying with an ERC-6492 signature) skips the ETH check on the paid route; here it may be refused for gas',
];

/** `get` reads one parameter. Throws only on an unexpected failure (answer 502); a refusal is an answer. */
export async function checkAgentTrade(get: (key: string) => string | null | undefined): Promise<{ status: number; body: TradeCheckAnswer | { error: string } }> {
  const rawAccount = get('account');
  if (rawAccount && !isAddress(rawAccount)) return { status: 400, body: { error: 'account must be a 0x address on Base' } };
  const account = rawAccount ? getAddress(rawAccount) : null;
  const symbol = get('symbol') ?? '';
  const side = get('side') === 'sell' ? 'sell' : 'buy';
  const input = await readAgentTrade(get);
  const base = { symbol, side, walletChecked: false, notChecked: NOT_CHECKED } as const;
  if (!input.ok) {
    // A bad call is a 400 here too; a plan that says wait or skip is an answer.
    if (input.status === 400) return { status: 400, body: { error: input.error } };
    return { status: 200, body: { ...base, pass: false, refusedBecause: input.error, tradeStatus: input.status, amountIn: null, usdcIn: null, plan: input.plan ?? null, estimate: null } };
  }
  const { req, plan, maxCostBp } = input;
  const amounts = { amountIn: req.amountIn.toString(), usdcIn: req.side === 'buy' ? Number(req.amountIn) / 10 ** USDC.decimals : null };
  const ans = { ...base, symbol: req.stock.symbol, side: req.side, ...amounts, plan, walletChecked: Boolean(account) };
  try {
    if (account) await agentWalletChecks(req, account, { keepUsdcRaw: FEE_RAW });
    const pool = await agentPoolChecks(req, maxCostBp);
    const prices = pool.sim.amountOut != null ? await pricesFor(req, pool.state, pool.sim.amountOut) : null;
    return {
      status: 200,
      body: { ...ans, pass: true, refusedBecause: null, tradeStatus: 200, estimate: { amountOut: pool.sim.amountOut?.toString() ?? null, costBp: pool.sim.costBp, prices } },
    };
  } catch (err) {
    if (!(err instanceof SwapError)) throw err;
    // A failed read (5xx) is not an answer about the trade.
    if (err.status >= 500) return { status: err.status, body: { error: err.message } };
    return { status: 200, body: { ...ans, pass: false, refusedBecause: err.message, tradeStatus: err.status, estimate: null } };
  }
}
