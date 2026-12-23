// The size limits in getRoute (shared by quoteSwap and buildSwap): $25k per swap, and a stock buy at most
// MAX_BUY_DEPTH_SHARE of its live pool depth. KyberSwap and the pool read are mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const depth = { usd: 50_000 as number | null, usdc: null as number | null };
vi.mock('../lib/market/quote', () => ({
  getCachedPoolState: vi.fn(async () => {
    if (depth.usd == null) throw new Error('rpc down');
    return {};
  }),
  poolDepth: vi.fn(() => ({ totalUsd: depth.usd, usdcUsd: depth.usdc ?? depth.usd! / 2, stockShares: depth.usd! / 2 })),
  midPriceUsd: () => 1,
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
  depth.usdc = null;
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

describe('lighter routes (2026-12-07)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('names only the market-maker venues, whole and as the maker alone', async () => {
    const { makerVenues } = await import('../lib/swap/swapBuild');
    expect(makerVenues(['metric-propamm/aero-cl', 'aero-cl'])).toEqual(['metric-propamm/aero-cl', 'metric-propamm']);
    expect(makerVenues(['kipseli-prop', 'aero-cl', 'pmm-20', 'pancake-v3', 'uniswap-v4-fee', 'aerodrome-cl-3'])).toEqual(['kipseli-prop', 'pmm-20']);
    expect(makerVenues(['aero-cl', 'uniswap-v4-fee'])).toEqual([]);
    expect(makerVenues(['propeller-cl', 'apropos', 'pmmx-pool/aero-cl'])).toEqual(['pmmx-pool/aero-cl', 'pmmx-pool']);
    expect(makerVenues(['x-propamm2', 'prop3/aero-cl'])).toEqual(['x-propamm2', 'prop3/aero-cl', 'prop3']);
  });

  it('prefers a route with a quarter less gas that returns at most 5 bp less', async () => {
    const { preferLighterRoute } = await import('../lib/swap/swapBuild');
    // Real pairs from 2026-12-07: NVDAc $2 (827k -> 467k, 2.5 bp more), METAc $100 (1.07M -> 581k, 0.9 bp less).
    expect(preferLighterRoute({ gas: '827247', amountOut: '1533955' }, { gas: '467166', amountOut: '1534344' })).toBe(true);
    expect(preferLighterRoute({ gas: '1068831', amountOut: '15375558' }, { gas: '581331', amountOut: '15374153' })).toBe(true);
    // NVDAc $100: 9.8 bp less is too much; keep the heavier route.
    expect(preferLighterRoute({ gas: '925081', amountOut: '76772916' }, { gas: '576415', amountOut: '76697818' })).toBe(false);
    // Not a quarter lighter, or no gas figure.
    expect(preferLighterRoute({ gas: '800000', amountOut: '1000' }, { gas: '700000', amountOut: '1000' })).toBe(false);
    expect(preferLighterRoute({ amountOut: '1000' }, { gas: '100000', amountOut: '1000' })).toBe(false);
  });

  /** KyberSwap's /routes: a heavy route through a market maker, and a lighter one when that maker is excluded. */
  function kyberWithMaker(lightOut: string) {
    const calls: string[] = [];
    const built: { routeSummary: { amountOut: string } }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.includes('/route/build')) {
        built.push(JSON.parse(init!.body!));
        return new Response(JSON.stringify({ code: 0, data: { routerAddress: '0x0000000000000000000000000000000000000001', transactionValue: '0', data: '0x', amountIn: '1', amountOut: '1' } }), { status: 200 });
      }
      calls.push(url);
      const q = new URL(url).searchParams;
      const light = (q.get('excludedSources') ?? '').includes('metric-propamm');
      const summary = { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: q.get('amountIn'), amountInUsd: '100', amountOutUsd: '100', gasUsd: '0.01',
        ...(light ? { amountOut: lightOut, gas: '467166', route: [[{ exchange: 'aerodrome-cl-3' }]] } : { amountOut: '1000000', gas: '827247', route: [[{ exchange: 'metric-propamm/aero-cl' }]] }) };
      return new Response(JSON.stringify({ code: 0, data: { routerAddress: KYBER_ROUTER, routeSummary: summary } }), { status: 200 });
    }));
    return { calls, built };
  }

  it('asks once more without the maker for the site (preview and build alike), and builds the lighter route', async () => {
    const { buildSwap } = await import('../lib/swap/swapBuild');
    const { calls, built } = kyberWithMaker('999800'); // 2 bp less, 43% less gas
    expect((await quoteSwap(req('NVDAc', 'sell', 100))).amountOut).toBe('1000000');
    expect(calls).toHaveLength(1);
    // The site's preview takes the same lighter route the build will, so the review card matches it.
    expect((await quoteSwap(req('NVDAc', 'sell', 100), { lighter: true })).amountOut).toBe('999800');
    expect(calls).toHaveLength(3);
    calls.length = 0;
    await expect(buildSwap(req('NVDAc', 'sell', 100), '0x00000000000000000000000000000000000000aa', { lighter: true })).rejects.toThrow('unexpected router');
    expect(calls).toHaveLength(2);
    expect(new URL(calls[1]).searchParams.get('excludedSources')).toBe('metric-propamm/aero-cl,metric-propamm');
    expect(built[0].routeSummary.amountOut).toBe('999800');
  });

  it('keeps the heavier route when the lighter one returns too little, or the second ask fails', async () => {
    const { buildSwap } = await import('../lib/swap/swapBuild');
    const { calls, built } = kyberWithMaker('999000'); // 10 bp less
    await expect(buildSwap(req('NVDAc', 'sell', 100), '0x00000000000000000000000000000000000000aa', { lighter: true })).rejects.toThrow('unexpected router');
    expect(calls).toHaveLength(2);
    expect(built[0].routeSummary.amountOut).toBe('1000000');
    vi.unstubAllGlobals();
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/route/build')) return new Response(JSON.stringify({ code: 0, data: { routerAddress: '0x0000000000000000000000000000000000000001', transactionValue: '0', data: '0x' } }), { status: 200 });
      if (++n > 1) return new Response(JSON.stringify({ message: 'rate limited' }), { status: 429 });
      const q = new URL(url).searchParams;
      return new Response(JSON.stringify({ code: 0, data: { routerAddress: KYBER_ROUTER, routeSummary: { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: q.get('amountIn'), amountOut: '1000000', amountInUsd: '100', amountOutUsd: '100', gasUsd: '0.01', gas: '827247', route: [[{ exchange: 'metric-propamm/aero-cl' }]] } } }), { status: 200 });
    }));
    await expect(buildSwap(req('NVDAc', 'sell', 100), '0x00000000000000000000000000000000000000aa', { lighter: true })).rejects.toThrow('unexpected router');
    expect(n).toBe(2);
  });

  it('keeps the first route when the second answer is malformed, and agent builds never ask twice', async () => {
    const { buildSwap } = await import('../lib/swap/swapBuild');
    for (const bad of [{ routerAddress: 'nope', routeSummary: {} }, { routerAddress: KYBER_ROUTER }, { routerAddress: KYBER_ROUTER, routeSummary: { amountOut: '1.5' } }, { routerAddress: KYBER_ROUTER, routeSummary: { amountOut: '999900', route: undefined } }]) {
      vi.unstubAllGlobals();
      let n = 0;
      const built: { routeSummary: { amountOut: string } }[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
        if (url.includes('/route/build')) {
          built.push(JSON.parse(init!.body!));
          return new Response(JSON.stringify({ code: 0, data: { routerAddress: '0x0000000000000000000000000000000000000001', transactionValue: '0', data: '0x' } }), { status: 200 });
        }
        const q = new URL(url).searchParams;
        if (++n > 1) {
          const second = 'routeSummary' in bad && bad.routeSummary && 'amountOut' in bad.routeSummary
            ? { ...bad, routeSummary: { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: q.get('amountIn'), gas: '400000', route: [[{ exchange: 'aero-cl' }]], ...bad.routeSummary } }
            : bad;
          return new Response(JSON.stringify({ code: 0, data: second }), { status: 200 });
        }
        return new Response(JSON.stringify({ code: 0, data: { routerAddress: KYBER_ROUTER, routeSummary: { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: q.get('amountIn'), amountOut: '1000000', amountInUsd: '100', amountOutUsd: '100', gasUsd: '0.01', gas: '827247', route: [[{ exchange: 'metric-propamm/aero-cl' }]] } } }), { status: 200 });
      }));
      await expect(buildSwap(req('NVDAc', 'sell', 100), '0x00000000000000000000000000000000000000aa', { lighter: true })).rejects.toThrow('unexpected router');
      expect(n).toBe(2);
      expect(built[0].routeSummary.amountOut).toBe('1000000');
    }
    // An agent trade's build (no `lighter`) asks KyberSwap for one route only.
    const { calls } = kyberWithMaker('999800');
    await expect(buildSwap(req('NVDAc', 'sell', 100), '0x00000000000000000000000000000000000000aa', { deadline: 1_800_000_000 })).rejects.toThrow('unexpected router');
    expect(calls).toHaveLength(1);
  });
});

describe('a pool with no real market', () => {
  it('refuses a buy under $10,000 without asking KyberSwap, however small', async () => {
    depth.usd = 9_999;
    mockKyber(5);
    await expect(quoteSwap(req('SONYc', 'buy', 5))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/^No real market yet: SONYc.*a sell is still checked as usual/) });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a buy from a one-sided pool, deep on paper', async () => {
    depth.usd = 60_000;
    depth.usdc = 0.27;
    mockKyber(5);
    await expect(quoteSwap(req('SONYc', 'buy', 5))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/^No real market yet/) });
  });

  it('still sells there', async () => {
    depth.usd = 40;
    mockKyber(5);
    expect(await quoteSwap(req('SONYc', 'sell', 5))).toMatchObject({ side: 'sell' });
  });

  it('allows a buy again from $15,000', async () => {
    depth.usd = 15_000;
    mockKyber(500);
    expect(await quoteSwap(req('SONYc', 'buy', 500))).toMatchObject({ side: 'buy' });
  });
});
