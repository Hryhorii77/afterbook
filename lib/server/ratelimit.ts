import { Ratelimit, type Duration } from '@upstash/ratelimit';
import { redis } from './redis';
import { RATE_LIMITS, READ_LIMITS } from './rateLimits';

/** What callers read from `.limit()`: the Upstash result's shape, trimmed to what they use. */
interface LimitResult {
  success: boolean;
  reset: number;
}

/** A fixed-window count kept in this server instance's memory: no Redis request, so it can sit on
 *  routes every open tab polls (CLAUDE.md, Redis budget). Each warm instance counts on its own, so it
 *  is a brake on one client hammering a route, not an exact limit. */
export class MemoryLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly tokens: number,
    private readonly windowMs: number,
  ) {}
  limit(key: string, now = Date.now()): LimitResult {
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      if (this.windows.size > 10_000) {
        for (const [k, v] of this.windows) if (now - v.start >= this.windowMs) this.windows.delete(k);
      }
      this.windows.set(key, { start: now, count: 1 });
      return { success: true, reset: now + this.windowMs };
    }
    w.count += 1;
    return { success: w.count <= this.tokens, reset: w.start + this.windowMs };
  }
}

/** An Upstash limiter that keeps working when Redis doesn't. On 2026-10-18 the Upstash plan hit its
 *  monthly request cap and every `.limit()` threw, which took swaps, Baskets and Share down with a
 *  500. Now a Redis error falls back to a per-instance count with the same rate: looser (each
 *  serverless instance counts on its own), but the routes stay up. */
class SafeLimiter {
  private readonly upstash: Ratelimit;
  private readonly local: MemoryLimiter;
  constructor(
    prefix: string,
    tokens: number,
    window: Duration,
    windowMs: number,
    /** Tokens per window for the in-memory count. Lower than `tokens` where the limit guards a shared
     *  outside budget (KyberSwap, Glider): every warm instance counts on its own. */
    fallbackTokens = tokens,
  ) {
    this.local = new MemoryLimiter(fallbackTokens, windowMs);
    this.upstash = new Ratelimit({ redis: redis!, limiter: Ratelimit.slidingWindow(tokens, window), prefix });
  }
  async limit(key: string): Promise<LimitResult> {
    try {
      const { success, reset } = await this.upstash.limit(key);
      return { success, reset };
    } catch (err) {
      console.error('rate limiter: Redis unavailable, counting in memory', err instanceof Error ? err.message : err);
      return this.local.limit(key);
    }
  }
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;

// Null when Redis isn't configured — same posture as everywhere else in
// this app, but callers here should treat a null limiter as "can't verify,
// refuse" rather than "allow," since the whole point of a key system is the
// check actually happening.
export const tapeLimiter = redis ? new SafeLimiter('ratelimit:tape', RATE_LIMITS.apiTape.tokens, RATE_LIMITS.apiTape.window, RATE_LIMITS.apiTape.windowMs) : null;

// Abuse guard on key creation itself, not a hard security boundary — this
// is a free, frictionless self-serve flow by design.
export const keyCreationLimiter = redis ? new SafeLimiter('ratelimit:keys', RATE_LIMITS.apiKeys.tokens, RATE_LIMITS.apiKeys.window, RATE_LIMITS.apiKeys.windowMs) : null;

// Outbound-click logging (lib/server/clicks.ts) is analytics, not a security
// boundary, but it's still a public unauthenticated write — this just
// keeps one browser tab from being able to flood the log, not a real
// abuse defense.
export const clickLimiter = redis ? new SafeLimiter('ratelimit:clicks', 30, '1 m', MINUTE) : null;

// Every /api/baskets/* call spends the shared Glider tenant key, whose own
// rate limits are per IP (ours, since calls come from Vercel) — so this keeps
// one visitor from burning the budget for everyone else.
export const basketLimiter = redis ? new SafeLimiter('ratelimit:baskets', 20, '1 m', MINUTE, 10) : null;

// Share snapshots (lib/share/shareSnapshot.ts) are a public write that stores ~5 KB per share for 30
// days: generous for a person sharing, tight enough that one client can't fill the store.
export const shareLimiter = redis ? new SafeLimiter('ratelimit:share', 20, '10 m', 10 * MINUTE) : null;

// /api/swap/* calls KyberSwap through our keyed gateway (since #169; its rate limit is shared by every visitor), so one
// visitor's open swap panel (a quote every 15 s plus builds; a heavy route's quote or build asks twice since 2026-12-07)
// must not use it up for everyone.
export const swapLimiter = redis ? new SafeLimiter('ratelimit:swap', 30, '1 m', MINUTE, 15) : null;

// Agent trades (/api/v1/x402/trade) that reach KyberSwap, site-wide (2026-12-03, reviews of #267): the route shares the
// panel's KyberSwap budget. Every build that reaches it counts here, with a high cap (a paid build is $0.02, so a low
// one could be bought out to block every agent); refusals after KyberSwap, which are free, have their own lower hourly
// count in the route (agentTradeRefusals).
export const agentTradeKyberLimiter = redis ? new SafeLimiter('ratelimit:agenttrade:kyber', 1200, '1 h', 60 * 60_000, 300) : null;
// And per paying wallet, so one wallet signing free refusals can't use up the site-wide hour by itself (re-review of #267).
export const agentTradeWalletLimiter = redis ? new SafeLimiter('ratelimit:agenttrade:wallet', 20, '1 h', 60 * 60_000, 20) : null;

// Public read routes that cost chain reads (and, for history, a Redis read) per call. In memory, not
// Redis: these are polled by every open tab. Generous next to what the app itself sends (My Lots reads
// /api/lots once per wallet; the tape page polls the others once a minute and on a stock change).
export const readLimiters = {
  lots: new MemoryLimiter(READ_LIMITS.lots.tokens, READ_LIMITS.lots.windowMs),
  basename: new MemoryLimiter(READ_LIMITS.basename.tokens, READ_LIMITS.basename.windowMs),
  read: new MemoryLimiter(READ_LIMITS.read.tokens, READ_LIMITS.read.windowMs),
};

// The trade plan (/api/agent/plan) calls Claude, which is billed per call: a few plans an hour per
// visitor, and a ceiling for the whole site per day so a script can't run up the bill. Over either,
// the plan is still made and explained in fixed words; only the Claude call is skipped.
const HOUR = 60 * MINUTE;
export const agentLimiter = redis ? new SafeLimiter('ratelimit:agent', 10, '1 h', HOUR, 5) : null;
export const agentDailyLimiter = redis ? new SafeLimiter('ratelimit:agent-day', 500, '1 d', 24 * HOUR, 100) : null;

// The free MCP plan tools (app/api/mcp/route.ts) read pools and save a plan link to Redis on every call:
// per caller across every instance (the in-memory limitRead counts each instance on its own), and a
// ceiling on links saved site-wide per day. Past the daily one the plan still answers, without a link.
// Paid x402 plans aren't held to either: payment is their throttle.
export const mcpPlanLimiter = redis ? new SafeLimiter('ratelimit:mcp-plan', RATE_LIMITS.mcpPlan.tokens, RATE_LIMITS.mcpPlan.window, RATE_LIMITS.mcpPlan.windowMs, 5) : null;
export const planLinkDailyLimiter = redis ? new SafeLimiter('ratelimit:planlink-day', RATE_LIMITS.planLinkDay.tokens, RATE_LIMITS.planLinkDay.window, RATE_LIMITS.planLinkDay.windowMs, 50) : null;
