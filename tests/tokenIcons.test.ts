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
vi.mock('../lib/stocks/tokens', () => ({ STOCKS: [{ tokenAddress: '0xnvda', cashTicker: 'NVDA' }] }));

beforeEach(() => Object.assign(fx, { wait: 0, fail: false, calls: 0, url: 'https://metadata.coinbase.com/equity_icons/nvda.png', symbol: 'NVDAc' }));

describe('getTokenIcons', () => {
  it('a slow list: the page gets letter tiles after the wait, and the next page gets the icons the read brought back', async () => {
    vi.resetModules();
    const { getTokenIcons } = await import('../lib/stocks/coinbaseIcons');
    fx.wait = 200;
    const t0 = Date.now();
    expect(await getTokenIcons(20)).toEqual({});
    expect(Date.now() - t0).toBeLessThan(150);
    await new Promise((r) => setTimeout(r, 250));
    fx.wait = 1000; // the next read is slow too: the last good map is used meanwhile
    const icons = await getTokenIcons(20);
    expect(Object.keys(icons)).toEqual(['NVDA']);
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
    expect(await again.getTokenIcons(500)).toEqual({});
  });
});

describe('iconAlertText (daily job)', () => {
  it('alerts when most tracked stocks get no icon, with a sample of the new form; quiet otherwise', async () => {
    const { iconAlertText } = await import('../lib/stocks/coinbaseIcons');
    expect(iconAlertText([{ contract_address: '0xNVDA', symbol: 'NVDAc', icon_url: 'https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png' }])).toBeNull();
    const text = iconAlertText([{ contract_address: '0xNVDA', symbol: 'NVDAc', icon_url: 'https://cdn.coinbase.com/new/NVDAc.png' }]);
    expect(text).toContain('only 0 of 1');
    expect(text).toContain('https://cdn.coinbase.com/new/NVDAc.png');
    expect(iconAlertText([])).toContain('only 0 of 1');
  });
});
