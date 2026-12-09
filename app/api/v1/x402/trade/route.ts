// GET /api/v1/x402/trade: a checked swap for the agent's own wallet to sign and send (owner, 2026-12-03, $0.02).
// The wallet is the one that paid for the call; the agent's operator declares its owner is eligible (notUsPerson=true:
// not a US person, not in a sanctioned region or anywhere tokenized stocks are prohibited; the UK is allowed, as on the
// site, owner 2026-12-04; each wallet's declaration is recorded). There is no IP gate: an
// agent's server location says nothing about its user (Bankr's stock gate is per account, and a raw transaction its
// skill sends isn't documented as gated). A buy passes the trade plan's own checks first (checkPlan: the gap, earnings,
// the cost limit, the $25k and 10%-of-pool caps), and may be sized down by them; a trade must be worth $1 to $25k (the plan's $10 minimum isn't used here) and
// at most 10% of the pool. Both sides are held to maxCostBp, first on the pool's own simulated fill (before KyberSwap is
// asked), then on the real quote, and must be within 1% of the pool.
// Built by lib/swap/agentTrade.ts on the same buildSwap/checkSwapCalldata path as the site. Read-only: Afterbook never
// signs or sends. Any refusal is a status of 400 or more (4xx, or 502/503 when a read or KyberSwap fails) and isn't charged
// (x402 settles only answers under 400).
import { AGENT_DECLARATION_TTL_S } from '@/lib/legal/retention';
import { NextRequest, NextResponse } from 'next/server';
import { withX402 } from '@x402/next';
import { parseUnits } from 'viem';
import { getStock, USDC } from '@/lib/stocks/tokens';
import { checkPlan } from '@/lib/agent/runPlan';
import { parsePlanInput } from '@/lib/agent/plan';
import { buildAgentTrade, paymentOf } from '@/lib/swap/agentTrade';
import { parseSlippageBps, SwapError, type SwapRequest } from '@/lib/swap/swap';
import { rememberBuiltSwap } from '@/lib/swap/swapLog';
import { agentTradeKyberLimiter, agentTradeWalletLimiter, swapLimiter } from '@/lib/server/ratelimit';
import { PLAN_DEFAULTS, PLAN_LIMITS } from '@/lib/agent/limits';
import { redis } from '@/lib/server/redis';
import { limitRead } from '@/lib/server/readGuard';
import { siteUrl } from '@/lib/share/siteUrl';
import { x402Configured, getX402Server, X402_PAYOUT_ADDRESS, X402_NETWORK, X402_PRICE } from '@/lib/server/x402';
import { bazaarListing, x402Route } from '@/lib/server/x402Discovery';
import { withPrecheck } from '@/lib/server/x402Precheck';
import { unknownParam } from '@/lib/server/x402Routes';

export const revalidate = 0;
export const maxDuration = 60;

const refuse = (error: string, status = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ error, charged: false, ...extra }, { status });

async function handler(request: NextRequest) {
  // Per caller, in memory, like every other paid route: the handler runs after the payment is verified and before it
  // settles, so copies of one signed payment sent at once each get this far (real-money review, 2026-12-03).
  const limited = limitRead(request, 'agent-trade', 'lots');
  if (limited) return limited;
  const params = request.nextUrl.searchParams;
  const bad = unknownParam('trade', params);
  if (bad) return refuse(bad);
  if (params.get('notUsPerson') !== 'true') return refuse('notUsPerson=true is required: tokenized stocks are not for US persons');
  const payment = paymentOf(request.headers);
  if (!payment) return refuse('could not read the paying wallet from the payment');
  const account = payment.payer;
  // Per paying wallet, in Redis like the site's swaps (30 a minute): many agents can share one server's IP.
  if (!swapLimiter || !redis) return refuse('rate limiter unavailable', 503);
  if (!(await swapLimiter.limit(`agent:${account.toLowerCase()}`)).success) return refuse('too many trades from this wallet, try again in a minute', 429);
  // One build per payment: a copy of the same signed payment (only one of which can settle) gets nothing more.
  const usedKey = payment.nonce ? `x402trade:${account.toLowerCase()}:${payment.nonce.slice(0, 80)}` : null;
  if (usedKey) {
    // Fails closed: without the store, one payment could be built many times (fourth review of #267).
    const first = await redis.set(usedKey, 1, { nx: true, ex: 3600 }).catch(() => undefined);
    if (first === undefined) return refuse('the trade store is unavailable, try again shortly', 503);
    if (!first) return refuse('this payment was already used for a trade; sign a new one', 409);
  }
  const stage: Stage = { kyber: false, failKey: null };
  const res = await build(params, account, stage, payment.undeployed);
  // A failure before KyberSwap was asked (a tape or pool read, 5xx) frees the payment for a retry with the same header.
  // Once KyberSwap was asked the payment stays used, so free retries can't spend its shared budget (review of #267).
  if (usedKey && res.status >= 500 && !stage.kyber) await redis.del(usedKey).catch(() => undefined);
  // A refusal or failure after KyberSwap was asked is free, so it counts against the paying wallet. The count was already
  // taken before KyberSwap was asked (so parallel calls can't all get past the cap, sixth review of #267): a built trade
  // gives it back. A KyberSwap failure (5xx) also adds the wallet to the breaker's set of failing wallets. Bookkeeping.
  if (stage.failKey) {
    const p = redis.pipeline();
    if (res.status < 400) p.decr(stage.failKey);
    else if (res.status >= 500) p.sadd(breakerKey(), account.toLowerCase()).expire(breakerKey(), 3 * 600);
    await p.exec().catch(() => undefined);
  }
  return res;
}

/** The x402 fee in raw USDC ("$0.02" → 20000), which the paying wallet must keep besides a buy. */
/** The wording behind notUsPerson=true (x402Routes.ts' description): bump it when that changes. */
const DECLARATION_VERSION = '2026-12-04: not a US person; not in a sanctioned country or region, or where local law prohibits tokenized stocks';

/** How long a built trade is valid: the swap's onchain deadline, so a stale route can't fill after it (owner,
 *  2026-12-04: 2 minutes, room for an agent to check, approve, wait a block and send). Counted from the moment KyberSwap is asked to build it, so the answer has nearly all of it; buildAgentTrade proves it when the node can simulate. */
const VALID_FOR_S = 120;

const FEE_RAW = parseUnits(X402_PRICE.replace('$', ''), USDC.decimals);

/** Refusals and failures after KyberSwap was asked (reviews of #267). They are free, so each counts against the paying
 *  wallet: 5 over the current and previous half hour (30 to 60 minutes), then a 429 before KyberSwap; an agent with a few
 *  honest refusals (a price move) is back within the hour. Paid builds never count. Site-wide there is only a short circuit
 *  breaker: when 10 different wallets hit a KyberSwap failure (5xx) within about 10 minutes, every build pauses for about
 *  10 minutes, so no one wallet, and no handful of them, can pause the route for everyone. */
const MAX_WALLET_FAILURES = 5;
const BREAKER_WALLETS = 10;
const HALF_HOUR = 30 * 60_000;
const TEN_MIN = 10 * 60_000;
const failKey = (wallet: string, slot = Math.floor(Date.now() / HALF_HOUR)) => `agenttrade:fails:${wallet}:${slot}`;
const breakerKey = (slot = Math.floor(Date.now() / TEN_MIN)) => `agenttrade:kyberfailwallets:${slot}`;
async function breakerWallets(): Promise<number> {
  const s = Math.floor(Date.now() / TEN_MIN);
  const [a, b] = await Promise.all([redis!.scard(breakerKey(s)), redis!.scard(breakerKey(s - 1))]).catch(() => [0, 0]);
  return Math.max(Number(a ?? 0), Number(b ?? 0));
}

interface Stage {
  /** KyberSwap was asked for a route (the payment then stays used). */
  kyber: boolean;
  /** The wallet's failure count taken for this build, given back if it succeeds. */
  failKey: string | null;
}

async function beforeKyber(stage: Stage, account: `0x${string}`) {
  if (!agentTradeKyberLimiter || !agentTradeWalletLimiter || !redis) throw new SwapError('rate limiter unavailable', 503);
  const wallet = account.toLowerCase();
  if ((await breakerWallets()) >= BREAKER_WALLETS) throw new SwapError('agent trades are paused for a few minutes after KyberSwap failed for several wallets; try again in about 10 minutes', 503);
  // The wallet's own hourly builds first: a wallet over them must never take a site-wide slot (fifth review of #267).
  if (!(await agentTradeWalletLimiter.limit(wallet)).success) throw new SwapError('this wallet has built 20 trades in the last hour; try again later', 429);
  // Take one failure up front, atomically (INCR), and check the total with it: parallel calls each see the others'.
  const slot = Math.floor(Date.now() / HALF_HOUR);
  const key = failKey(wallet, slot);
  const taken = await redis.pipeline().incr(key).expire(key, 2 * 3600).get<number>(failKey(wallet, slot - 1)).exec<[number, number, number | null]>().catch(() => null);
  if (!taken) throw new SwapError('the trade store is unavailable, try again shortly', 503);
  if (Number(taken[0]) + Number(taken[2] ?? 0) > MAX_WALLET_FAILURES) {
    await redis.decr(key).catch(() => undefined);
    throw new SwapError(`this wallet had ${MAX_WALLET_FAILURES} trades refused or failed after a route was built in the last 30 to 60 minutes; try again later`, 429);
  }
  stage.failKey = key;
  if (!(await agentTradeKyberLimiter.limit('all')).success) {
    await redis.decr(key).catch(() => undefined);
    stage.failKey = null;
    throw new SwapError('agent trades are busy right now, try again later', 503);
  }
  stage.kyber = true;
}

async function build(params: URLSearchParams, account: `0x${string}`, stage: Stage, undeployed: boolean): Promise<NextResponse> {

  const stock = getStock(params.get('symbol') ?? '');
  if (!stock) return refuse('unknown symbol');
  const side = params.get('side');
  if (side !== 'buy' && side !== 'sell') return refuse('side must be buy or sell');
  const slippageBps = parseSlippageBps(params.get('slippageBps') || undefined);
  if (typeof slippageBps === 'string') return refuse(slippageBps);

  let amountIn: bigint;
  let maxCostBp: number = PLAN_DEFAULTS.maxCostBp;
  let plan: Record<string, unknown> | null = null;
  try {
    if (side === 'buy') {
      // The plan's checks on this one stock, with the agent's limits; its size is the most this buy may spend.
      const input = parsePlanInput(
        { symbols: [stock.symbol], budgetUsd: params.get('usdcIn'), maxPremiumBp: params.get('maxPremiumBp') || undefined, maxCostBp: params.get('maxCostBp') || undefined, earningsDays: params.get('earningsDays') || undefined },
        (s) => !!getStock(s),
        { minUsd: PLAN_LIMITS.agentTradeMinUsd },
      );
      if (typeof input === 'string') return refuse(input);
      maxCostBp = input.maxCostBp;
      const { legs } = await checkPlan(input);
      const leg = legs[0];
      plan = { verdict: leg?.verdict ?? 'skip', usd: leg?.usd ?? null, costBp: leg?.costBp ?? null, gapBp: leg?.gapBp ?? null, decidedBy: leg?.decidedBy ?? null, reasons: leg?.reasons ?? [] };
      if (!leg || leg.verdict !== 'buy' || !((leg.usd ?? 0) > 0)) {
        return refuse(`the plan's checks say ${leg?.verdict ?? 'skip'}: ${leg?.decidedBy ?? 'this stock could not be checked'}`, 422, { plan });
      }
      // The plan already sized it to the cent: toFixed(2), not a second floor, so 1.15 stays 1.15 (review of #269).
      amountIn = parseUnits(leg.usd!.toFixed(2), USDC.decimals);
    } else {
      const raw = params.get('tokensIn') ?? '';
      const decimals = raw.split('.')[1]?.length ?? 0;
      if (!/^[0-9]{1,12}(\.[0-9]{1,18})?$/.test(raw) || decimals > stock.decimals) return refuse(`tokensIn must be a number of ${stock.symbol} tokens with at most ${stock.decimals} decimals`);
      amountIn = parseUnits(raw, stock.decimals);
      if (amountIn <= BigInt(0)) return refuse('tokensIn must be above zero');
      const cost = params.get('maxCostBp');
      if (cost) {
        const n = Number(cost);
        if (!Number.isFinite(n) || n < 1 || n > PLAN_LIMITS.maxCostBp) return refuse(`maxCostBp must be between 1 and ${PLAN_LIMITS.maxCostBp}`);
        maxCostBp = n;
      }
    }

    const req: SwapRequest = { stock, side, amountIn, slippageBps };
    const { swap, transactions, check, deadline } = await buildAgentTrade(req, account, { maxCostBp, keepUsdcRaw: FEE_RAW, undeployedSmartWallet: undeployed, beforeKyber: () => beforeKyber(stage, account), validForS: VALID_FOR_S });
    // So /api/swap/log can verify the mined swap and count it (source 'x402'). Bookkeeping: never fails the trade.
    await rememberBuiltSwap(swap, account, 'x402');
    // A record of the eligibility declaration behind each built trade (owner, 2026-12-04): when this wallet first and last
    // declared notUsPerson=true. One small hash per wallet (expiry below). Bookkeeping: never fails the trade.
    const now = Date.now();
    const decl = `agenttrade:declared:${account.toLowerCase()}`;
    // Kept 400 days from the last build, like the swap log; `version` names the declaration's wording, so a record shows
    // what was declared (review of #267).
    await redis!.pipeline().hsetnx(decl, 'firstAt', now).hset(decl, { lastAt: now, version: DECLARATION_VERSION }).hincrby(decl, 'builds', 1).expire(decl, AGENT_DECLARATION_TTL_S).exec().catch((err) => console.error('[/api/v1/x402/trade] declaration record', err instanceof Error ? err.message : err));
    return NextResponse.json({
      symbol: stock.symbol,
      side,
      account,
      plan,
      quote: swap.quote,
      minAmountOut: swap.minAmountOut,
      slippageBps,
      // The swap's onchain deadline: mined after it, the swap reverts. Call again (with a new payment) rather than send.
      validUntil: new Date(deadline * 1000).toISOString(),
      // Send in order from `account`, each after the one before is mined. The swap's minimum protects the fill; the
      // deadline stops a stale route, so send within two minutes or call again.
      transactions,
      // Decoded back from `transactions` themselves. Before signing, check them against the constants in AGENTS.md
      // (router, token addresses, your own wallet): the site's browser re-checks every build; an agent has to.
      check,
      report: { method: 'POST', url: `${siteUrl}/api/swap/log`, body: { hash: '<the swap transaction hash>' } },
    });
  } catch (err) {
    if (err instanceof SwapError) return refuse(err.message, err.status >= 400 ? err.status : 502);
    console.error('[/api/v1/x402/trade]', err);
    return refuse('trade unavailable, try again shortly', 502);
  }
}

export const GET: (request: NextRequest) => Promise<NextResponse> = x402Configured
  ? withPrecheck('trade', withX402<unknown>(
      handler,
      x402Route('trade', {
        ...bazaarListing('trade'),
        accepts: { scheme: 'exact', price: X402_PRICE, network: X402_NETWORK, payTo: X402_PAYOUT_ADDRESS! },
        description:
          'A checked swap between USDC and one of Afterbook’s tracked Coinbase tokenized stocks on Base, built for the wallet that pays for this call: an exact approval if needed, then the KyberSwap router call, each with Afterbook’s Builder Code, and simulated on Base first when the node supports it. Buys pass the trade plan’s checks first. The agent’s wallet signs and sends; Afterbook never does. Requires notUsPerson=true.',
      }),
      getX402Server(),
    ))
  : async () => NextResponse.json({ error: 'x402 tier not configured' }, { status: 503 });
