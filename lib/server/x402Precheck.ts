// Free 400s before the paywall (2026-12-02, agents' feedback): a wrong theme or an unsupported parameter used to get a
// 402 first, so an agent had to sign a payment to learn the call was bad (it was never charged, but it had to sign).
// This runs the checks that need no read (parameter names, types, ranges, choices, known symbols, and the plan and
// basket parsers) before withX402, and answers a bad call with a free 400. A call that passes goes to the paywall as
// before, and the handler keeps its own checks. It decides nothing about payment: it can only refuse.
import { NextResponse, type NextRequest } from 'next/server';
import { getStock } from '../stocks/tokens';
import { parseGapAlerts } from '../market/gapAlerts';
import { planFromQuery, basketFromQuery } from '../agent/x402Input';
import { X402_DISCOVERY, unknownParam, type ParamSchema, type X402Route } from './x402Routes';

function badValue(key: string, p: ParamSchema, v: string): string | null {
  if (key === 'symbol') return getStock(v) ? null : 'unknown symbol';
  if (p.enum) return p.enum.includes(v) ? null : `${key} must be one of: ${p.enum.join(', ')}`;
  if (p.pattern) return new RegExp(p.pattern).test(v) ? null : `${key} is not in the right form`;
  if (p.type === 'string') return null;
  const n = v.trim() === '' ? NaN : Number(v);
  const range = [
    p.minimum != null ? `at least ${p.minimum}` : p.exclusiveMinimum != null ? `more than ${p.exclusiveMinimum}` : null,
    p.maximum != null ? `at most ${p.maximum}` : p.exclusiveMaximum != null ? `under ${p.exclusiveMaximum}` : null,
  ].filter(Boolean);
  const want = `${key} must be ${p.type === 'integer' ? 'a whole number' : 'a number'}${range.length ? `, ${range.join(' and ')}` : ''}`;
  if (!Number.isFinite(n) || (p.type === 'integer' && !Number.isInteger(n))) return want;
  if (p.minimum != null && n < p.minimum) return want;
  if (p.maximum != null && n > p.maximum) return want;
  if (p.exclusiveMinimum != null && n <= p.exclusiveMinimum) return want;
  if (p.exclusiveMaximum != null && n >= p.exclusiveMaximum) return want;
  return null;
}

/** Why a call to `route` is bad without reading anything, or null. An empty value of an optional parameter counts as
 *  left out (the handlers take their default for it, and agents that fill templates send them). */
export function precheck(route: X402Route, params: URLSearchParams): string | null {
  if (route === 'plan') {
    const p = planFromQuery(params, (s) => !!getStock(s));
    return typeof p === 'string' ? p : null;
  }
  if (route === 'basket') {
    const b = basketFromQuery(params);
    return typeof b === 'string' ? b : null;
  }
  const bad = unknownParam(route, params);
  if (bad) return bad;
  if (route === 'gap-alerts') {
    const q = parseGapAlerts(params, (s) => getStock(s)?.symbol ?? null);
    return typeof q === 'string' ? q : null;
  }
  const d = X402_DISCOVERY[route];
  const props = d.properties as Record<string, ParamSchema>;
  for (const r of d.required) if (params.get(r) == null) return `missing parameter: ${r}`;
  for (const [k, v] of params) {
    if (v === '' && !(d.required as readonly string[]).includes(k)) continue;
    const why = badValue(k, props[k], v);
    if (why) return why;
  }
  if (route === 'trade') {
    const side = params.get('side');
    if (side === 'buy' && (!params.get('usdcIn') || params.has('tokensIn'))) return 'a buy takes usdcIn (and no tokensIn)';
    if (side === 'sell' && (!params.get('tokensIn') || params.has('usdcIn'))) return 'a sell takes tokensIn (and no usdcIn)';
    if (side === 'sell' && ['maxPremiumBp', 'earningsDays'].some((k) => params.has(k))) return 'maxPremiumBp and earningsDays are a buy’s checks; a sell takes only maxCostBp';
  }
  if (route === 'liquidation-capacity' && params.has('collateralShares') !== params.has('borrowUsd')) {
    return 'pass both collateralShares and borrowUsd, or neither';
  }
  return null;
}

/** Wraps a paid route's GET: a call that fails `precheck` gets a free 400 instead of the 402. A bare GET (no query at
 *  all) still gets the 402: it is how the price and payTo are read (the vercel-env-verify skill, Coinbase's validator,
 *  x402 indexers), not a call that went wrong (real-money review, 2026-12-02). */
export function withPrecheck(route: X402Route, paid: (request: NextRequest) => Promise<NextResponse>) {
  return async (request: NextRequest): Promise<NextResponse> => {
    if (request.nextUrl.search === '') return paid(request);
    const bad = precheck(route, request.nextUrl.searchParams);
    if (bad) return NextResponse.json({ error: bad, charged: false }, { status: 400 });
    return paid(request);
  };
}
