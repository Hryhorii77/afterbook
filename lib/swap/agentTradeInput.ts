// What an agent trade asks for, read the same way by the paid route (/api/v1/x402/trade) and the free check
// (/api/v1/trade-check, the MCP tool check_trade): the stock, the side, the amount, slippage and the cost limit, and for
// a buy the trade plan's own checks (checkPlan), which may size it down. Moved out of the paid route unchanged
// (2026-12-17). Can throw what checkPlan throws (a tape read): callers answer that as a 502.
import { parseUnits } from 'viem';
import { getStock, USDC } from '../stocks/tokens';
import { checkPlan } from '../agent/runPlan';
import { parsePlanInput, type PlanNight } from '../agent/plan';
import { PLAN_DEFAULTS, PLAN_LIMITS } from '../agent/limits';
import { parseSlippageBps, type SwapRequest } from './swap';

export interface AgentTradePlan {
  verdict: string;
  usd: number | null;
  costBp: number | null;
  gapBp: number | null;
  /** What gapBp is measured from: close, price, pre-market price or after-hours price (Yahoo's). */
  gapAgainst: string | null;
  /** At night, the approximate gap from Chainlink's newer price; it can only turn a buy into a wait (plan.ts nightHeld). */
  night: PlanNight | null;
  decidedBy: string | null;
  reasons: string[];
}

export type AgentTradeInput =
  | { ok: true; req: SwapRequest; slippageBps: number; maxCostBp: number; plan: AgentTradePlan | null }
  | { ok: false; error: string; status: number; plan?: AgentTradePlan };

/** `get` reads one parameter (query string or MCP arguments, as strings). */
export async function readAgentTrade(get: (key: string) => string | null | undefined): Promise<AgentTradeInput> {
  const stock = getStock(get('symbol') ?? '');
  if (!stock) return { ok: false, error: 'unknown symbol', status: 400 };
  const side = get('side');
  if (side !== 'buy' && side !== 'sell') return { ok: false, error: 'side must be buy or sell', status: 400 };
  const slippageBps = parseSlippageBps(get('slippageBps') || undefined);
  if (typeof slippageBps === 'string') return { ok: false, error: slippageBps, status: 400 };

  let amountIn: bigint;
  let maxCostBp: number = PLAN_DEFAULTS.maxCostBp;
  let plan: AgentTradePlan | null = null;
  if (side === 'buy') {
    // The plan's checks on this one stock, with the agent's limits; its size is the most this buy may spend.
    const input = parsePlanInput(
      { symbols: [stock.symbol], budgetUsd: get('usdcIn'), maxPremiumBp: get('maxPremiumBp') || undefined, maxCostBp: get('maxCostBp') || undefined, earningsDays: get('earningsDays') || undefined },
      (s) => !!getStock(s),
      { minUsd: PLAN_LIMITS.agentTradeMinUsd },
    );
    if (typeof input === 'string') return { ok: false, error: input, status: 400 };
    maxCostBp = input.maxCostBp;
    const { legs } = await checkPlan(input);
    const leg = legs[0];
    plan = { verdict: leg?.verdict ?? 'skip', usd: leg?.usd ?? null, costBp: leg?.costBp ?? null, gapBp: leg?.gapBp ?? null, gapAgainst: leg?.gapAgainst ?? null, night: leg?.night ?? null, decidedBy: leg?.decidedBy ?? null, reasons: leg?.reasons ?? [] };
    if (!leg || leg.verdict !== 'buy' || !((leg.usd ?? 0) > 0)) {
      return { ok: false, error: `the plan's checks say ${leg?.verdict ?? 'skip'}: ${leg?.decidedBy ?? 'this stock could not be checked'}`, status: 422, plan };
    }
    // The plan already sized it to the cent: toFixed(2), not a second floor, so 1.15 stays 1.15 (review of #269).
    amountIn = parseUnits(leg.usd!.toFixed(2), USDC.decimals);
  } else {
    const raw = get('tokensIn') ?? '';
    const decimals = raw.split('.')[1]?.length ?? 0;
    if (!/^[0-9]{1,12}(\.[0-9]{1,18})?$/.test(raw) || decimals > stock.decimals) return { ok: false, error: `tokensIn must be a number of ${stock.symbol} tokens with at most ${stock.decimals} decimals`, status: 400 };
    amountIn = parseUnits(raw, stock.decimals);
    if (amountIn <= BigInt(0)) return { ok: false, error: 'tokensIn must be above zero', status: 400 };
    const cost = get('maxCostBp');
    if (cost) {
      const n = Number(cost);
      if (!Number.isFinite(n) || n < 1 || n > PLAN_LIMITS.maxCostBp) return { ok: false, error: `maxCostBp must be between 1 and ${PLAN_LIMITS.maxCostBp}`, status: 400 };
      maxCostBp = n;
    }
  }
  return { ok: true, req: { stock, side, amountIn, slippageBps }, slippageBps, maxCostBp, plan };
}
