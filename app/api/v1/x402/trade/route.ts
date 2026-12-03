// GET /api/v1/x402/trade: a checked swap for the agent's own wallet to sign and send (owner, 2026-12-03, $0.02).
// The wallet is the one that paid for the call; the agent's operator declares its owner is eligible (notUsPerson=true:
// not in the US, the UK, a sanctioned region or anywhere tokenized stocks are prohibited). There is no IP gate: an
// agent's server location says nothing about its user (Bankr's stock gate is per account, and a raw transaction its
// skill sends isn't documented as gated). A buy passes the trade plan's own checks first (checkPlan: the gap, earnings,
// the cost limit, the $25k and 10%-of-pool caps), and may be sized down by them; a sell gets the swap's caps and checks.
// Built by lib/swap/agentTrade.ts on the same buildSwap/checkSwapCalldata path as the site. Read-only: Afterbook never
// signs or sends. Any refusal is a status of 400 or more (4xx, or 502/503 when a read or KyberSwap fails) and isn't charged
// (x402 settles only answers under 400).
import { NextRequest, NextResponse } from 'next/server';
import { withX402 } from '@x402/next';
import { parseUnits } from 'viem';
import { getStock, USDC } from '@/lib/stocks/tokens';
import { checkPlan } from '@/lib/agent/runPlan';
import { parsePlanInput } from '@/lib/agent/plan';
import { buildAgentTrade, paymentOf } from '@/lib/swap/agentTrade';
import { parseSlippageBps, SwapError, type SwapRequest } from '@/lib/swap/swap';
import { rememberBuiltSwap } from '@/lib/swap/swapLog';
import { swapLimiter } from '@/lib/server/ratelimit';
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
    const first = await redis.set(usedKey, 1, { nx: true, ex: 3600 }).catch(() => 'OK');
    if (!first) return refuse('this payment was already used for a trade; sign a new one', 409);
  }
  const res = await build(request, params, account);
  // A failure on our side or KyberSwap's (5xx) frees the payment for a retry with the same header; a refusal (4xx)
  // or a built trade keeps it used (re-review, 2026-12-03).
  if (usedKey && res.status >= 500) await redis.del(usedKey).catch(() => undefined);
  return res;
}

async function build(request: NextRequest, params: URLSearchParams, account: `0x${string}`): Promise<NextResponse> {

  const stock = getStock(params.get('symbol') ?? '');
  if (!stock) return refuse('unknown symbol');
  const side = params.get('side');
  if (side !== 'buy' && side !== 'sell') return refuse('side must be buy or sell');
  const slippageBps = parseSlippageBps(params.get('slippageBps') || undefined);
  if (typeof slippageBps === 'string') return refuse(slippageBps);

  let amountIn: bigint;
  let plan: Record<string, unknown> | null = null;
  try {
    if (side === 'buy') {
      // The plan's checks on this one stock, with the agent's limits; its size is the most this buy may spend.
      const input = parsePlanInput(
        { symbols: [stock.symbol], budgetUsd: params.get('usdcIn'), maxPremiumBp: params.get('maxPremiumBp') || undefined, maxCostBp: params.get('maxCostBp') || undefined, earningsDays: params.get('earningsDays') || undefined },
        (s) => !!getStock(s),
      );
      if (typeof input === 'string') return refuse(input);
      const { legs } = await checkPlan(input);
      const leg = legs[0];
      plan = { verdict: leg?.verdict ?? 'skip', usd: leg?.usd ?? null, costBp: leg?.costBp ?? null, gapBp: leg?.gapBp ?? null, decidedBy: leg?.decidedBy ?? null, reasons: leg?.reasons ?? [] };
      if (!leg || leg.verdict !== 'buy' || !((leg.usd ?? 0) > 0)) {
        return refuse(`the plan's checks say ${leg?.verdict ?? 'skip'}: ${leg?.decidedBy ?? 'this stock could not be checked'}`, 422, { plan });
      }
      amountIn = parseUnits(String(Math.floor(leg.usd! * 100) / 100), USDC.decimals);
    } else {
      const raw = params.get('tokensIn') ?? '';
      const decimals = raw.split('.')[1]?.length ?? 0;
      if (!/^[0-9]{1,12}(\.[0-9]{1,18})?$/.test(raw) || decimals > stock.decimals) return refuse(`tokensIn must be a number of ${stock.symbol} tokens with at most ${stock.decimals} decimals`);
      amountIn = parseUnits(raw, stock.decimals);
      if (amountIn <= BigInt(0)) return refuse('tokensIn must be above zero');
    }

    const req: SwapRequest = { stock, side, amountIn, slippageBps };
    const { swap, transactions } = await buildAgentTrade(req, account);
    // So /api/swap/log can verify the mined swap and count it (source 'x402'). Bookkeeping: never fails the trade.
    await rememberBuiltSwap(swap, account, 'x402');
    return NextResponse.json({
      symbol: stock.symbol,
      side,
      account,
      plan,
      quote: swap.quote,
      minAmountOut: swap.minAmountOut,
      slippageBps,
      // Send in order from `account`, each after the one before is mined. The swap's minimum protects the fill; a
      // route goes stale, so send within a minute or call again.
      transactions,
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
          'A checked swap between USDC and one of Afterbook’s tracked Coinbase tokenized stocks on Base, built for the wallet that pays for this call: an exact approval if needed, then the KyberSwap router call, each with Afterbook’s Builder Code, dry-run on Base. Buys pass the trade plan’s checks first. The agent’s wallet signs and sends; Afterbook never does. Requires notUsPerson=true.',
      }),
      getX402Server(),
    ))
  : async () => NextResponse.json({ error: 'x402 tier not configured' }, { status: 503 });
