// The server half of in-app swaps: asks KyberSwap's aggregator for a route and a transaction (with
// Afterbook's KyberSwap API key, kyberClient.ts) and checks it with checkSwapCalldata before any
// browser sees it. Server-only, so neither the API key nor this code can end up in a browser bundle;
// what browsers need (the router address, limits, types, the pure checks) stays in swap.ts.
import 'server-only';
import { getAddress, type Hex } from 'viem';
import type { CbStock } from '../stocks/tokens';
import { getCachedPoolState, getClient, poolDepth } from '../market/quote';
import { noMarketReason } from '../market/noMarket';
import { ETH_PRICE_QUOTE_CACHE_MS, ethToUsd, readEthUsd } from './ethPay';
import { KYBER_SOURCE, kyberBase, kyberHeaders, logKyberFailure, redactKyber } from './kyberClient';
import {
  checkSwapCalldata,
  KYBER_ROUTER,
  MAX_BUY_DEPTH_SHARE,
  MAX_MEME_SWAP_USD,
  MAX_SWAP_USD,
  SwapError,
  swapFee,
  tokensFor,
  type SwapFee,
  type SwapQuote,
  type SwapRequest,
  type SwapTx,
} from './swap';

/** Afterbook's fee for this request: never on a meme buy (the owner has not decided one), else swapFee(). */
function feeFor(req: SwapRequest): SwapFee | null {
  const fee = req.meme ? null : swapFee();
  // A fee on an ETH buy would be charged in ETH, which no check here (or in the browser) allows for yet.
  if (fee && req.payWith === 'ETH') throw new SwapError('paying with ETH is off while Afterbook charges a fee', 400);
  return fee;
}

/** USD per ETH for a buy paid with ETH: Chainlink's feed, cross-checked with the WETH/USDC pool (ethPay.ts). A failed
 *  read or a disagreement refuses (503: try again), never guesses. */
let lastEthUsd: { price: number; at: number } | null = null;

/** `cached`: the quote preview, polled every 15 s per open panel, may reuse a read up to ETH_PRICE_QUOTE_CACHE_MS old
 *  (per server instance); a build always reads fresh. */
async function ethUsdFor(req: SwapRequest, { cached = false }: { cached?: boolean } = {}): Promise<number | undefined> {
  if (req.payWith !== 'ETH') return undefined;
  if (cached && lastEthUsd && Date.now() - lastEthUsd.at < ETH_PRICE_QUOTE_CACHE_MS) return lastEthUsd.price;
  try {
    const price = await readEthUsd(getClient());
    lastEthUsd = { price, at: Date.now() };
    return price;
  } catch (err) {
    // No "try again" here: the panel's preview already says it retries, and a build's error is shown as it is.
    throw new SwapError(err instanceof Error && /ETH price|sequencer/.test(err.message) ? err.message : 'the ETH price could not be read', 503);
  }
}

async function kyber<T>(path: string, init?: { body: unknown }): Promise<T> {
  const res = await fetch(`${kyberBase()}${path}`, {
    method: init ? 'POST' : 'GET',
    headers: kyberHeaders(Boolean(init)),
    body: init ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json().catch(() => null)) as { code?: number; message?: string; data?: T } | null;
  logKyberFailure(res.status, path);
  // KyberSwap's message describes our request (e.g. "route not found"); it is passed on, with the API key
  // blanked out in case an auth or rate-limit error ever quotes it.
  // Only KyberSwap's 400 and 422 (a route it can't find, an amount it won't route) are about this request: a 422, so the
  // agent trade route counts it against the caller's wallet. Everything else stays 502, toward the site-wide breaker: a 401,
  // 403 or 404 is our own key or gateway broken (logKyberFailure in kyberClient.ts logs them as setup failures), and a 429,
  // a 5xx or a 200 without data is KyberSwap's side (reviews of #269, 2026-12-04). The panels show the message either way.
  const status = [400, 422].includes(res.status) ? 422 : 502;
  if (!res.ok || !json?.data) throw new SwapError(json?.message ? `KyberSwap: ${redactKyber(String(json.message)).slice(0, 120)}` : `KyberSwap answered ${res.status}`, status);
  return json.data;
}

interface RouteSummary {
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOut: string;
  amountInUsd: string;
  amountOutUsd: string;
  gasUsd: string;
  /** KyberSwap's own gas estimate for the route (a decimal string). */
  gas?: string;
  route: { exchange: string }[][];
  extraFee?: { feeAmount: string; chargeFeeBy: string; isInBps: boolean; feeReceiver: string };
}

const usdWhole = (n: number) => `$${Math.floor(n).toLocaleString('en-US')}`;

/** The pool's real depth in USD (the tape's number, from a pool-state read cached 20 s), for the buy
 *  cap. Refuses rather than guessing if the pool can't be read. */
async function poolDepthUsd(stock: CbStock): Promise<number> {
  const state = await getCachedPoolState(stock).catch(() => null);
  const depth = state ? poolDepth(state, stock).totalUsd : NaN;
  if (!Number.isFinite(depth) || depth <= 0) throw new SwapError(`could not read ${stock.symbol}'s pool depth; try again in a moment`, 503);
  return depth;
}

/** A route KyberSwap estimates above this much gas gets one second look without its market-maker venues (2026-12-07:
 *  routes through prop AMMs and RFQ makers took 0.83-1.07M gas against 0.33-0.58M through the pools, at about the
 *  same price, and the heavier the route, the more often a wallet's own gas limit ran short). */
export const HEAVY_ROUTE_GAS = 700_000;
/** The most the lighter route may give up, in bp of what the swap returns. */
export const LIGHTER_ROUTE_MAX_WORSE_BP = 5;

/** The market-maker venues of a route (RFQ "pmm-" makers and prop AMMs such as "metric-propamm" or "kipseli-prop"), as
 *  KyberSwap's excludedSources ids: each venue whole and, for a "maker/pool" pair, the maker alone. Pure, for the tests. */
export function makerVenues(venues: readonly string[]): string[] {
  // "pmm" as a word start (pmm-20), "prop" as a word (kipseli-prop) or "propamm" (metric-propamm), numbered or not; never a word that
  // merely contains them (a pool named "propeller").
  const maker = (v: string) => /(^|[-_/])pmm|(^|[-_/])prop(amm)?\d*($|[-_/])/i.test(v);
  const out = new Set<string>();
  for (const v of venues) {
    if (!maker(v)) continue;
    out.add(v);
    const head = v.split('/')[0];
    if (head !== v && maker(head)) out.add(head);
  }
  return [...out];
}

/** Whether a second route is the better one to build: at least a quarter less gas, and returning at most
 *  LIGHTER_ROUTE_MAX_WORSE_BP less. Pure, for the tests. */
export function preferLighterRoute(first: { gas?: string; amountOut: string }, alt: { gas?: string; amountOut: string }): boolean {
  const g1 = Number(first.gas), g2 = Number(alt.gas);
  if (!(g1 > 0) || !(g2 > 0) || g2 * 4 > g1 * 3) return false;
  return BigInt(alt.amountOut) * BigInt(10_000) >= BigInt(first.amountOut) * BigInt(10_000 - LIGHTER_ROUTE_MAX_WORSE_BP);
}

async function getRoute(req: SwapRequest, fee: SwapFee | null, { lighter = false, preview = false }: { lighter?: boolean; preview?: boolean } = {}): Promise<{ summary: RouteSummary; quote: SwapQuote }> {
  // A pool with no real market can't be bought (sells stay open, so nobody is stuck holding). One that can't be read is
  // refused too, like the depth cap below.
  if (!req.meme && req.side === 'buy') {
    const reason = await noMarketReason(req.stock).catch(() => {
      throw new SwapError(`could not read ${req.stock.symbol}'s pool depth; try again in a moment`, 503);
    });
    if (reason) throw new SwapError(`${reason}. Buying it is off until the pool holds more; a sell is still checked as usual`, 400);
  }
  const { tokenIn, tokenOut } = tokensFor(req);
  const params = new URLSearchParams({ tokenIn, tokenOut, amountIn: req.amountIn.toString() });
  if (fee) {
    // Always charged in USDC: on the way in for a buy, on the way out for a sell.
    params.set('feeAmount', String(fee.bps));
    params.set('isInBps', 'true');
    params.set('chargeFeeBy', req.side === 'buy' ? 'currency_in' : 'currency_out');
    params.set('feeReceiver', fee.recipient);
  }
  const data = await kyber<{ routeSummary: RouteSummary; routerAddress: string }>(`/routes?${params}`);
  let summary = data.routeSummary;
  if (getAddress(data.routerAddress) !== KYBER_ROUTER) throw new SwapError('unexpected router');
  const matches = (r: RouteSummary) =>
    getAddress(r.tokenIn) === tokenIn && getAddress(r.tokenOut) === tokenOut && r.amountIn === req.amountIn.toString() && Array.isArray(r.route) && r.route.every((p) => Array.isArray(p) && p.every((h) => typeof h?.exchange === 'string'));
  if (!matches(summary)) throw new SwapError('route does not match the request');
  // Only for the site's builds and its previews, so both pick the same route (one extra KyberSwap call when the route is
  // heavy; never agent trades, which get a padded gas limit and whose site-wide limiter counts one build as one route and
  // one build call): a route this heavy is asked
  // for once more without its market makers, and the lighter one is built if it returns about as much. Any failure of
  // the second ask keeps the first route; every check below runs on whichever is kept.
  const makers = lighter && Number(summary.gas) > HEAVY_ROUTE_GAS ? makerVenues(summary.route.flat().map((h) => h.exchange)) : [];
  if (makers.length) {
    try {
      const alt = new URLSearchParams(params);
      alt.set('excludedSources', makers.join(','));
      const second = await kyber<{ routeSummary: RouteSummary; routerAddress: string }>(`/routes?${alt}`);
      if (getAddress(second.routerAddress) === KYBER_ROUTER && matches(second.routeSummary) && preferLighterRoute(summary, second.routeSummary)) {
        summary = second.routeSummary;
      }
    } catch {
      // A failed or malformed second answer keeps the first route.
    }
  }
  // Paid with ETH: the caps use the ETH's value at Chainlink's price, or KyberSwap's own USD figure when that is higher
  // (never the lower of the two), so neither a lagging feed nor KyberSwap's pricing can let a buy past a cap.
  const ethUsd = await ethUsdFor(req, { cached: preview });
  const usdIn = ethUsd != null ? Math.max(ethToUsd(req.amountIn, ethUsd), Number(summary.amountInUsd) || 0) : Number(summary.amountInUsd);
  const cap = req.meme ? MAX_MEME_SWAP_USD : MAX_SWAP_USD;
  if (!(usdIn > 0) || usdIn > cap) throw new SwapError(`${req.meme ? 'meme buys' : 'swaps'} are limited to $${cap.toLocaleString('en-US')} each`, 400);
  if (!req.meme && req.side === 'buy') {
    const depth = await poolDepthUsd(req.stock);
    const depthCap = depth * MAX_BUY_DEPTH_SHARE;
    if (usdIn > depthCap) {
      throw new SwapError(
        `${req.stock.symbol} buys are limited to ${usdWhole(depthCap)} here: ${MAX_BUY_DEPTH_SHARE * 100}% of its pool's ${usdWhole(depth)} liquidity`,
        400,
      );
    }
  }
  return {
    summary,
    quote: {
      symbol: req.meme ? req.meme.pool.meme.symbol : req.stock.symbol,
      ...(req.meme ? { meme: getAddress(req.meme.pool.meme.address) } : {}),
      side: req.side,
      amountIn: summary.amountIn,
      amountOut: summary.amountOut,
      amountInUsd: ethUsd != null ? ethToUsd(req.amountIn, ethUsd) : usdIn,
      amountOutUsd: Number(summary.amountOutUsd),
      gasUsd: Number(summary.gasUsd),
      feeBps: fee?.bps ?? 0,
      venues: [...new Set(summary.route.flat().map((h) => h.exchange))],
      ...(typeof summary.gas === 'string' ? { routeGas: summary.gas } : {}),
      ...(ethUsd != null ? { payWith: 'ETH' as const, ethUsd } : {}),
    },
  };
}

/** `lighter`: the site's preview (/api/swap/quote) picks its route the way the site's build does, so the review card
 *  doesn't differ from the preview by the lighter route's up-to-5 bp (2026-12-07). */
export async function quoteSwap(req: SwapRequest, { lighter = false }: { lighter?: boolean } = {}): Promise<SwapQuote> {
  return (await getRoute(req, feeFor(req), { lighter, preview: true })).quote;
}

/** Builds the swap transaction for `account` and refuses it unless the decoded calldata is exactly
 *  what was asked for: router, function, tokens, recipient, amount, a floor within our slippage of the
 *  quote, Afterbook's fee (or none) and no permit. The browser only ever sees a transaction that passed. */
export async function buildSwap(req: SwapRequest, account: `0x${string}`, { deadline, lighter = false }: { deadline?: number; lighter?: boolean } = {}): Promise<SwapTx> {
  const fee = feeFor(req);
  // `lighter`: the site's builds only (/api/swap/build): a heavy route gets one second look without its market makers.
  const { summary, quote } = await getRoute(req, fee, { lighter });
  // `deadline` (unix seconds): after it the swap reverts onchain. Only agent trades set it (owner, 2026-12-04: 2 minutes);
  // without it KyberSwap applies its own default (about 20 minutes), as the site always has.
  const built = await kyber<{ amountIn: string; amountOut: string; data: Hex; routerAddress: string; transactionValue: string }>(
    '/route/build',
    { body: { routeSummary: summary, sender: account, recipient: account, slippageTolerance: req.slippageBps, source: KYBER_SOURCE, ...(deadline != null ? { deadline } : {}) } },
  );
  if (getAddress(built.routerAddress) !== KYBER_ROUTER) throw new SwapError('unexpected router');
  // The ETH the transaction sends: exactly the amount paid for a buy paid with ETH, none for anything else.
  const value = req.payWith === 'ETH' ? req.amountIn.toString() : '0';
  if (built.transactionValue !== value) throw new SwapError(req.payWith === 'ETH' ? 'the swap’s ETH value does not match the amount' : 'swap must not send ETH');

  const minAmountOut = checkSwapCalldata(req, account, fee, built.data, BigInt(summary.amountOut), BigInt(built.transactionValue));
  return { quote, to: KYBER_ROUTER, data: built.data, minAmountOut: minAmountOut.toString(), spender: KYBER_ROUTER, tokenIn: tokensFor(req).tokenIn, value };
}

