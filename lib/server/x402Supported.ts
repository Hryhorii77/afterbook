import type { SupportedResponse } from '@x402/core/types';

// The facilitator's "supported kinds" answer, read once and shared by the paid routes running in the same server
// instance (2026-12-21; a route in another instance reads its own).
//
// Each route starts its own x402 server (lib/server/x402.ts), and each server asks the facilitator what it
// supports before it can price a call. Until 2026-12-21 all routes shared one server, and the library clears
// that server's list before every fetch: when one route's fetch failed (Dec 21, 09:37 UTC), every route that
// had already started saw an empty list and answered 500 until some request fetched it again (four paid calls
// over three minutes). Now one success serves them all, a failure is never kept, and any failed or slow read is
// tried again twice before a route gives up (the library itself retries only a 429).
//
// Only this read retries: it moves nothing. verify and settle are never retried here (a settle retry could
// take a payment twice).

/** Waits between attempts: three tries in all, about 1.3 s of waiting at most. */
export const SUPPORTED_RETRY_DELAYS_MS = [300, 1000] as const;
/** Each try's own deadline. The library waits up to 90 s per read (its default, which also covers settle, so it
 *  is not lowered there): three such tries would hold a paid request about 4.5 minutes, past every route's limit. */
export const SUPPORTED_ATTEMPT_MS = 8_000;
/** How long a good answer is reused. Supported kinds change only when Coinbase adds a network or scheme. */
export const SUPPORTED_TTL_MS = 60 * 60_000;

let cached: { at: number; value: Promise<SupportedResponse> } | null = null;

/** `once()`, or a rejection after `ms`. The read itself is left to finish or time out on its own (it moves nothing). */
function withDeadline<T>(once: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(`facilitator supported read took over ${ms} ms`)), ms);
  });
  return Promise.race([once(), late]).finally(() => clearTimeout(timer));
}

async function withRetries<T>(once: () => Promise<T>, delays: readonly number[], sleep: (ms: number) => Promise<void>, attemptMs: number): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    if (attempt > 0) await sleep(delays[attempt - 1]);
    try {
      return await withDeadline(once, attemptMs);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

const realSleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** The shared answer: one read in flight at a time across this instance's routes, at most about 25 s in all,
 *  a success kept for SUPPORTED_TTL_MS, a failure dropped so the next call fetches again. */
export function sharedSupported(
  fetchOnce: () => Promise<SupportedResponse>,
  {
    now = Date.now(),
    sleep = realSleep,
    delays = SUPPORTED_RETRY_DELAYS_MS,
    attemptMs = SUPPORTED_ATTEMPT_MS,
  }: { now?: number; sleep?: (ms: number) => Promise<void>; delays?: readonly number[]; attemptMs?: number } = {},
): Promise<SupportedResponse> {
  if (cached && now - cached.at < SUPPORTED_TTL_MS) return cached.value;
  const value = withRetries(fetchOnce, delays, sleep, attemptMs);
  const entry = { at: now, value };
  cached = entry;
  value.catch(() => {
    if (cached === entry) cached = null;
  });
  return value;
}

/** Tests only. */
export function resetSharedSupported(): void {
  cached = null;
}
