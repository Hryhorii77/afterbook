import { NextRequest, NextResponse } from 'next/server';
import { getGeoInfo } from '../server/geo';
import { swapLimiter } from '../server/ratelimit';

function callerIp(request: NextRequest): string {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

/** Front door for every /api/swap/* route, same posture as guardBasketRequest: the best-effort non-US
 *  gate fails closed (unknown country is refused, same as a US IP), and a missing rate limiter (no
 *  Redis) refuses rather than allows. Returns a response to send back, or null to proceed. */
export async function guardSwapRequest(request: NextRequest): Promise<NextResponse | null> {
  const geo = await getGeoInfo();
  if (!geo.nonUs) return NextResponse.json({ error: 'not available in your region' }, { status: 403 });
  if (!swapLimiter) return NextResponse.json({ error: 'rate limiter unavailable' }, { status: 503 });
  const { success } = await swapLimiter.limit(callerIp(request));
  if (!success) return NextResponse.json({ error: 'too many requests, try again in a minute' }, { status: 429 });
  return null;
}

/** For /api/swap/log only: the rate limit without the region gate (2026-12-03). Reporting a hash moves nothing (the
 *  server reads the transaction from the chain and counts it only if it is a swap Afterbook built), and an agent that
 *  traded through /api/v1/x402/trade reports from its own server, wherever that is. The build route keeps the gate. */
export async function guardSwapReport(request: NextRequest): Promise<NextResponse | null> {
  if (!swapLimiter) return NextResponse.json({ error: 'rate limiter unavailable' }, { status: 503 });
  const { success } = await swapLimiter.limit(`log:${callerIp(request)}`);
  if (!success) return NextResponse.json({ error: 'too many requests, try again in a minute' }, { status: 429 });
  return null;
}
