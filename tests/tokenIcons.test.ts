import { describe, expect, it, vi, beforeEach } from 'vitest';

// The root layout awaits getTokenIcons on every page (2026-11-25): a slow Coinbase list must not hold the page.
const fx = vi.hoisted(() => ({ wait: 0, fail: false, calls: 0, url: 'https://metadata.coinbase.com/equity_icons/nvda.png', symbol: 'NVDAc' }));
vi.mock('../lib/stocks/coinbaseListGuard', () => ({
  getCoinbaseStockList: async () => {
    fx.calls++;
    await new Promise((r) => setTimeout(r, fx.wait));
    if (fx.fail) throw new Error('down');
    return [{ contract_address: '0xNVDA', symbol: fx.symbol, icon_url: fx.url }];
  },
}));
vi.mock('../lib/stocks/tokens', () => ({ STOCKS: [{ tokenAddress: '0xnvda', cashTicker: 'NVDA', symbol: 'NVDAc' }] }));

beforeEach(() => Object.assign(fx, { wait: 0, fail: false, calls: 0, url: 'https://metadata.coinbase.com/equity_icons/nvda.png', symbol: 'NVDAc' }));

describe('getTokenIcons', () => {
  it('a slow list: the page gets each stock’s address by symbol after the wait (it was letter tiles until 2026-12-26), and the next page gets the icons the read brought back', async () => {
    vi.resetModules();
    const { getTokenIcons } = await import('../lib/stocks/coinbaseIcons');
    fx.wait = 200;
    const t0 = Date.now();
    expect(await getTokenIcons(20)).toEqual({ NVDA: 'https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png' });
    expect(Date.now() - t0).toBeLessThan(150);
    await new Promise((r) => setTimeout(r, 250));
    fx.wait = 1000; // the next read is slow too: the last good map is used meanwhile
    const icons = await getTokenIcons(20);
    expect(icons).toEqual({ NVDA: 'https://metadata.coinbase.com/equity_icons/nvda.png' });
    fx.wait = 0; // a failed read keeps it too
    fx.fail = true;
    await new Promise((r) => setTimeout(r, 1050));
    expect(await getTokenIcons(200)).toEqual(icons);
  });
  it('a list that can’t be read on a new server: addresses by symbol, each one the check accepts', async () => {
    vi.resetModules();
    fx.fail = true;
    const { getTokenIcons, iconsBySymbol, trustedIconUrl } = await import('../lib/stocks/coinbaseIcons');
    expect(await getTokenIcons(200)).toEqual(iconsBySymbol());
    expect(trustedIconUrl(iconsBySymbol().NVDA, 'NVDAc')).toBe(iconsBySymbol().NVDA);
  });
  it('a quick list is returned as is; one read at a time', async () => {
    vi.resetModules();
    const { getTokenIcons } = await import('../lib/stocks/coinbaseIcons');
    const [a, b] = await Promise.all([getTokenIcons(500), getTokenIcons(500)]);
    expect(a).toEqual(b);
    expect(fx.calls).toBe(1);
  });
});

describe('trustedIconUrl', () => {
  it("accepts Coinbase's two icon forms, the API one only for the token's own symbol", async () => {
    const { trustedIconUrl } = await import('../lib/stocks/coinbaseIcons');
    expect(trustedIconUrl('https://metadata.coinbase.com/equity_icons/1fee9b7a.png', 'NVDAc')).toBe('https://metadata.coinbase.com/equity_icons/1fee9b7a.png');
    expect(trustedIconUrl('https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png', 'NVDAc')).toBe('https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png');
    expect(trustedIconUrl('https://api.coinbase.com/v1/tokenized-stocks/images/TSLAc.png', 'NVDAc')).toBeNull();
    expect(trustedIconUrl('https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png?x=1', 'NVDAc')).toBeNull();
    expect(trustedIconUrl('https://api.coinbase.com/v1/other/NVDAc.png', 'NVDAc')).toBeNull();
    expect(trustedIconUrl('https://evil.example/equity_icons/x.png', 'NVDAc')).toBeNull();
    expect(trustedIconUrl('https://metadata.coinbase.com/equity_icons/../x.png', 'NVDAc')).toBeNull();
    expect(trustedIconUrl(undefined, 'NVDAc')).toBeNull();
  });
});

describe('getTokenIcons with the list as Coinbase serves it since 2026-12-16', () => {
  it("passes the API form through for the token's own symbol, and drops another token's", async () => {
    vi.resetModules();
    fx.url = 'https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png';
    const { getTokenIcons } = await import('../lib/stocks/coinbaseIcons');
    expect(await getTokenIcons(500)).toEqual({ NVDA: fx.url });
    vi.resetModules();
    fx.url = 'https://api.coinbase.com/v1/tokenized-stocks/images/TSLAc.png';
    const again = await import('../lib/stocks/coinbaseIcons');
    expect(await again.getTokenIcons(500)).toEqual({ NVDA: 'https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png' }); // its own, never TSLA's
  });
});

describe('iconAlert (daily job)', () => {
  const ok = { contract_address: '0xNVDA', symbol: 'NVDAc', icon_url: 'https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png' };
  it('quiet when every tracked stock has a logo that loads', async () => {
    const { iconAlert } = await import('../lib/stocks/coinbaseIcons');
    expect(iconAlert([ok], null)).toBeNull();
  });
  it('names the missing stock and quotes its own rejected URL; the key is what is broken', async () => {
    const { iconAlert } = await import('../lib/stocks/coinbaseIcons');
    const a = iconAlert([{ contract_address: '0xNVDA', symbol: 'NVDAc', icon_url: 'https://cdn.coinbase.com/new/NVDAc.png' }, { contract_address: '0xOTHER', symbol: 'Xc', icon_url: 'https://fine.example/x.png' }], null)!;
    expect(a.text).toContain('1 of 1 tracked stocks get no logo');
    expect(a.text).toContain('https://cdn.coinbase.com/new/NVDAc.png');
    expect(a.text).not.toContain('fine.example');
    expect(a.key).toBe('NVDAc|');
    expect(iconAlert([ok], 'x answered 404')!.key).toBe('|load');
  });
});

describe('iconLoadProblem', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const api = 'https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png';
  const meta = 'https://metadata.coinbase.com/equity_icons/abc.png';
  // A fake web: url -> answers in order (the last repeats); counts calls.
  const web = (routes: Record<string, (() => Response | Error)[]>) => {
    const calls: string[] = [];
    const f = (async (u: string) => {
      calls.push(u);
      const list = routes[u] ?? [() => new Response('nope', { status: 404 })];
      const a = (list.length > 1 ? list.shift()! : list[0])();
      if (a instanceof Error) throw a;
      return a;
    }) as unknown as typeof fetch;
    return { f, calls };
  };
  const redirect = (to: string) => () => new Response(null, { status: 302, headers: { location: to } });
  const ok = (body: BodyInit) => () => new Response(body);
  it('follows an allowed redirect to a PNG', async () => {
    const { iconLoadProblem } = await import('../lib/stocks/coinbaseIcons');
    expect(await iconLoadProblem([api], web({ [api]: [redirect(meta)], [meta]: [ok(png)] }).f, 0)).toBeNull();
  });
  it('stops at a hop to a host the CSP does not allow, without loading it', async () => {
    const { iconLoadProblem } = await import('../lib/stocks/coinbaseIcons');
    const w = web({ [api]: [redirect('https://cdn.example/abc.png')] });
    expect(await iconLoadProblem([api], w.f, 0)).toContain("CSP img-src doesn't allow");
    expect(w.calls).toEqual([api]);
  });
  it('flags a 404 and a non-image at once', async () => {
    const { iconLoadProblem } = await import('../lib/stocks/coinbaseIcons');
    const w = web({});
    expect(await iconLoadProblem([api], w.f, 0)).toContain('404');
    expect(w.calls).toHaveLength(1);
    expect(await iconLoadProblem([api], web({ [api]: [ok('<html>')] }).f, 0)).toContain('did not return an image');
  });
  it('retries a blip once: a 503 then a PNG passes, two network errors alert', async () => {
    const { iconLoadProblem } = await import('../lib/stocks/coinbaseIcons');
    expect(await iconLoadProblem([meta], web({ [meta]: [() => new Response('x', { status: 503 }), ok(png)] }).f, 0)).toBeNull();
    const w = web({ [meta]: [() => new Error('timeout')] });
    expect(await iconLoadProblem([meta], w.f, 0)).toContain('could not be downloaded');
    expect(w.calls).toHaveLength(2);
  });
  it('reads at most the first bytes of a large body', async () => {
    const { iconLoadProblem } = await import('../lib/stocks/coinbaseIcons');
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(pulled === 1 ? png : new Uint8Array(1 << 20)); } });
    expect(await iconLoadProblem([meta], web({ [meta]: [ok(body)] }).f, 0)).toBeNull();
    expect(pulled).toBeLessThan(10);
  });
});

describe('probeSample', () => {
  it('spreads the probes across the list', async () => {
    const { probeSample } = await import('../lib/stocks/coinbaseIcons');
    expect(probeSample([...Array(39).keys()])).toEqual([0, 13, 25, 38]);
    expect(probeSample([1, 2])).toEqual([1, 2]);
  });
});
