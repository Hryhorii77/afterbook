import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The paid routes' start-up (2026-12-21): on Dec 21 at 09:37 UTC one route's "which payments do you support" read
// failed, and because all routes shared one x402 server, whose list the library clears before every read, four other
// paid calls answered 500 for three minutes. Each route now has its own server, and the read is shared and retried.

vi.mock('@coinbase/x402', () => ({ createFacilitatorConfig: () => ({ url: 'https://facilitator.test' }) }));
// @x402/next re-exports core's server; the Next adapter itself can't load under Vitest.
vi.mock('@x402/next', async () => ({ x402ResourceServer: (await import('@x402/core/server')).x402ResourceServer }));
vi.mock('../lib/server/x402Ledger', () => ({ recordSettlement: async () => {} }));

const SUPPORTED = { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:8453' }], extensions: [], signers: {} };
const PAY_TO = '0x9b3F000000000000000000000000000000006Bae';

describe('sharedSupported', () => {
  beforeEach(async () => (await import('../lib/server/x402Supported')).resetSharedSupported());
  const noSleep = { sleep: async () => {} };

  it('retries a failed read twice, waiting 300 ms then 1 s', async () => {
    const { sharedSupported } = await import('../lib/server/x402Supported');
    const waits: number[] = [];
    let calls = 0;
    const value = await sharedSupported(
      async () => {
        calls++;
        if (calls < 3) throw new Error('fetch failed');
        return SUPPORTED as never;
      },
      { sleep: async (ms) => void waits.push(ms) },
    );
    expect(value).toBe(SUPPORTED);
    expect(calls).toBe(3);
    expect(waits).toEqual([300, 1000]);
  });

  it('gives up after three tries and keeps nothing, so the next call reads again', async () => {
    const { sharedSupported } = await import('../lib/server/x402Supported');
    let calls = 0;
    const fail = async () => {
      calls++;
      throw new Error('fetch failed');
    };
    await expect(sharedSupported(fail, noSleep)).rejects.toThrow('fetch failed');
    expect(calls).toBe(3);
    const ok = await sharedSupported(async () => SUPPORTED as never, noSleep);
    expect(ok).toBe(SUPPORTED);
  });

  it('gives each try 8 s, so a hung facilitator fails the start-up in seconds, not minutes', async () => {
    vi.useFakeTimers();
    try {
      const { sharedSupported, SUPPORTED_ATTEMPT_MS } = await import('../lib/server/x402Supported');
      let calls = 0;
      const hang = () => {
        calls++;
        return new Promise<never>(() => {});
      };
      const result = sharedSupported(hang, noSleep);
      const settled = expect(result).rejects.toThrow('over 8000 ms');
      await vi.advanceTimersByTimeAsync(SUPPORTED_ATTEMPT_MS * 3);
      await settled;
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shares one read across routes and reuses a success for an hour', async () => {
    const { sharedSupported, SUPPORTED_TTL_MS } = await import('../lib/server/x402Supported');
    let calls = 0;
    const once = async () => {
      calls++;
      return SUPPORTED as never;
    };
    const t = 1_000_000;
    await Promise.all([sharedSupported(once, { now: t }), sharedSupported(once, { now: t })]);
    await sharedSupported(once, { now: t + SUPPORTED_TTL_MS - 1 });
    expect(calls).toBe(1);
    await sharedSupported(once, { now: t + SUPPORTED_TTL_MS });
    expect(calls).toBe(2);
  });
});

describe('getX402Server', () => {
  const realFetch = globalThis.fetch;
  let facilitatorUp = true;
  let supportedReads = 0;

  beforeEach(async () => {
    vi.stubEnv('CDP_API_KEY_ID', 'id');
    vi.stubEnv('CDP_API_KEY_SECRET', 'secret');
    vi.stubEnv('X402_PAYOUT_ADDRESS', PAY_TO);
    vi.resetModules();
    facilitatorUp = true;
    supportedReads = 0;
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      if (!String(url).endsWith('/supported')) throw new Error(`unexpected ${String(url)}`);
      supportedReads++;
      if (!facilitatorUp) throw new TypeError('fetch failed');
      return new Response(JSON.stringify(SUPPORTED), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  const accepts = { scheme: 'exact', network: 'eip155:8453', payTo: PAY_TO, price: '$0.01' } as const;

  it('gives every route its own server, so one failed start-up leaves the others pricing calls', async () => {
    const { getX402Server } = await import('../lib/server/x402');
    const { resetSharedSupported } = await import('../lib/server/x402Supported');
    const tape = getX402Server();
    const lpRange = getX402Server();
    expect(tape).not.toBe(lpRange);

    await tape.initialize();
    expect(await tape.buildPaymentRequirements(accepts)).toHaveLength(1);

    // The Dec 21 case: the facilitator drops, and the next route to start fails its read.
    resetSharedSupported();
    facilitatorUp = false;
    await expect(lpRange.initialize()).rejects.toThrow();
    expect(supportedReads).toBe(1 + 3);

    // The route that had started still prices its calls (it used to answer 500 here).
    expect(await tape.buildPaymentRequirements(accepts)).toHaveLength(1);

    // And the failed one starts on its next try once the facilitator is back.
    facilitatorUp = true;
    await lpRange.initialize();
    expect(await lpRange.buildPaymentRequirements(accepts)).toHaveLength(1);
  });

  it('starts later routes from the shared answer, without another read', async () => {
    const { getX402Server } = await import('../lib/server/x402');
    await getX402Server().initialize();
    await getX402Server().initialize();
    expect(supportedReads).toBe(1);
  });
});
