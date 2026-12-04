// The size limits in getRoute (shared by quoteSwap and buildSwap): $25k per swap, and a stock buy at most
// MAX_BUY_DEPTH_SHARE of its live pool depth. KyberSwap and the pool read are mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const depth = { usd: 50_000 as number | null };
vi.mock('../lib/market/quote', () => ({
  getCachedPoolState: vi.fn(async () => {
    if (depth.usd == null) throw new Error('rpc down');
    return {};
  }),
  poolDepth: vi.fn(() => ({ totalUsd: depth.usd })),
}));

const { parseSwapRequest, KYBER_ROUTER, MAX_BUY_DEPTH_SHARE } = await import('../lib/swap/swap');
const { quoteSwap } = await import('../lib/swap/swapBuild');
const { getStock, USDC } = await import('../lib/stocks/tokens');

/** Answers KyberSwap's /routes the way the real API does, priced at `usd` for the input. */
function mockKyber(usd: number) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const q = new URL(url).searchParams;
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            routerAddress: KYBER_ROUTER,
            routeSummary: {
              tokenIn: q.get('tokenIn'),
              tokenOut: q.get('tokenOut'),
              amountIn: q.get('amountIn'),
              amountOut: '1000',
              amountInUsd: String(usd),
              amountOutUsd: String(usd),
              gasUsd: '0.01',
              route: [[{ exchange: 'aero-cl' }]],
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }),
  );
}

const req = (symbol: string, side: 'buy' | 'sell', usd: number) => {
  const stock = getStock(symbol)!;
  const decimals = side === 'buy' ? USDC.decimals : stock.decimals;
  const r = parseSwapRequest({ symbol, side, amountIn: String(Math.round(usd * 10 ** decimals)) });
  if (typeof r === 'string') throw new Error(r);
  return r;
};

beforeEach(() => {
  depth.usd = 50_000;
});
afterEach(() => vi.unstubAllGlobals());

describe('stock buy depth cap', () => {
  it(`allows a buy under ${MAX_BUY_DEPTH_SHARE * 100}% of the pool`, async () => {
    mockKyber(4_000);
    const q = await quoteSwap(req('SONYc', 'buy', 4_000));
    expect(q).toMatchObject({ symbol: 'SONYc', side: 'buy', amountInUsd: 4_000 });
  });

  it('refuses a buy over it with 400 and names the limit', async () => {
    mockKyber(6_000);
    await expect(quoteSwap(req('SONYc', 'buy', 6_000))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/limited to \$5,000 .*\$50,000/) });
  });

  it('refuses with 503 rather than guessing when the pool cannot be read', async () => {
    depth.usd = null;
    mockKyber(100);
    await expect(quoteSwap(req('SONYc', 'buy', 100))).rejects.toMatchObject({ status: 503 });
  });

  it('does not depth-cap a sell', async () => {
    mockKyber(20_000);
    await expect(quoteSwap(req('SONYc', 'sell', 20_000))).resolves.toMatchObject({ side: 'sell' });
  });

  it('leaves a deep pool to the $25k cap', async () => {
    depth.usd = 800_000;
    mockKyber(24_000);
    await expect(quoteSwap(req('NVDAc', 'buy', 24_000))).resolves.toMatchObject({ side: 'buy' });
    mockKyber(26_000);
    await expect(quoteSwap(req('NVDAc', 'buy', 26_000))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/\$25,000/) });
  });
});

describe('route checks', () => {
  it('refuses a route that names another router', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { routerAddress: '0x2222222222222222222222222222222222222222', routeSummary: {} } }))),
    );
    await expect(quoteSwap(req('NVDAc', 'buy', 100))).rejects.toThrow(/unexpected router/);
  });

  it('refuses a route for a different amount than asked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const q = new URL(url).searchParams;
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              routerAddress: KYBER_ROUTER,
              routeSummary: { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: '1', amountOut: '1', amountInUsd: '1', route: [] },
            },
          }),
        );
      }),
    );
    await expect(quoteSwap(req('NVDAc', 'buy', 100))).rejects.toThrow(/does not match the request/);
  });
});

describe('which KyberSwap host and header a quote uses', () => {
  afterEach(() => vi.unstubAllEnvs());
  const sent = () => {
    const [url, init] = (fetch as unknown as { mock: { calls: [string, { headers: Record<string, string> }][] } }).mock.calls[0];
    return { url, headers: init.headers };
  };

  it('with an API key: the keyed gateway, x-api-key only', async () => {
    vi.stubEnv('KYBERSWAP_API_KEY', 'test-key-123');
    mockKyber(100);
    await quoteSwap(req('NVDAc', 'sell', 100));
    const { url, headers } = sent();
    expect(url.startsWith('https://api.kyberswap.com/swap/base/api/v1/routes?')).toBe(true);
    expect(headers).toEqual({ 'x-api-key': 'test-key-123' });
  });

  it('without one: the public host with x-client-id afterbook', async () => {
    vi.stubEnv('KYBERSWAP_API_KEY', '');
    mockKyber(100);
    await quoteSwap(req('NVDAc', 'sell', 100));
    const { url, headers } = sent();
    expect(url.startsWith('https://aggregator-api.kyberswap.com/base/api/v1/routes?')).toBe(true);
    expect(headers).toEqual({ 'x-client-id': 'afterbook' });
  });
});

describe('KyberSwap errors (2026-12-04)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));
  it('only its 400 and 422 are a 422 (about this request); our key or URL broken (401, 403, 404), its 429 and 5xx stay 502', async () => {
    answer(400, { code: 4008, message: 'route not found' });
    await expect(quoteSwap(req('NVDAc', 'buy', 2))).rejects.toMatchObject({ status: 422, message: 'KyberSwap: route not found' });
    answer(422, { message: 'amount too small' });
    await expect(quoteSwap(req('NVDAc', 'buy', 2))).rejects.toMatchObject({ status: 422 });
    for (const s of [401, 403, 404]) {
      answer(s, { message: 'invalid api key' });
      await expect(quoteSwap(req('NVDAc', 'buy', 2))).rejects.toMatchObject({ status: 502 });
    }
    answer(429, { message: 'rate limited' });
    await expect(quoteSwap(req('NVDAc', 'buy', 2))).rejects.toMatchObject({ status: 502 });
    answer(503, {});
    await expect(quoteSwap(req('NVDAc', 'buy', 2))).rejects.toMatchObject({ status: 502, message: 'KyberSwap answered 503' });
  });
});

describe('buildSwap deadline (agent trades only, 2026-12-04)', () => {
  afterEach(() => vi.unstubAllGlobals());
  /** Captures the /route/build body; answers it with another router so buildSwap stops right after sending it. */
  function captureBuild(): { bodies: Record<string, unknown>[] } {
    const seen = { bodies: [] as Record<string, unknown>[] };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.includes('/route/build')) {
        seen.bodies.push(JSON.parse(init!.body!));
        return new Response(JSON.stringify({ code: 0, data: { routerAddress: '0x0000000000000000000000000000000000000001', transactionValue: '0', data: '0x', amountIn: '1', amountOut: '1' } }), { status: 200 });
      }
      const q = new URL(url).searchParams;
      return new Response(JSON.stringify({ code: 0, data: { routerAddress: KYBER_ROUTER, routeSummary: { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: q.get('amountIn'), amountOut: '1000', amountInUsd: '100', amountOutUsd: '100', gasUsd: '0.01', route: [[{ exchange: 'aero-cl' }]] } } }), { status: 200 });
    }));
    return seen;
  }
  it('sends no deadline unless asked (the site keeps KyberSwap’s default), and exactly the one asked for', async () => {
    const { buildSwap } = await import('../lib/swap/swapBuild');
    const account = '0x00000000000000000000000000000000000000aa';
    const seen = captureBuild();
    await expect(buildSwap(req('NVDAc', 'sell', 100), account)).rejects.toThrow('unexpected router');
    expect(seen.bodies[0]).not.toHaveProperty('deadline');
    await expect(buildSwap(req('NVDAc', 'sell', 100), account, { deadline: 1_800_000_000 })).rejects.toThrow('unexpected router');
    expect(seen.bodies[1].deadline).toBe(1_800_000_000);
  });
});
