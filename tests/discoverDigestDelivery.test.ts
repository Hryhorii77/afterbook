import { beforeEach, describe, expect, it, vi } from 'vitest';

// The daily discovery digest (2026-12-21): tokens are marked reported only once Telegram has accepted the digest,
// so a failed send reports them again on the next run instead of never. Offline: Redis is an in-memory fake,
// Telegram, Coinbase's list, the pool check and the daily saves are mocked.
const H = vi.hoisted(() => ({
  sets: new Map<string, Set<string>>(),
  delivered: true,
  /** When set, decides per message instead of `delivered`. */
  accept: null as null | ((text: string, n: number) => boolean),
  calls: 0,
  sent: [] as string[],
  list: [] as Record<string, unknown>[],
  depth: 40_000,
  price: { kind: 'ok', poolUsd: 1, stockUsd: 1 } as { kind: string; reason?: string; poolUsd?: number; stockUsd?: number },
  /** Symbols whose only pools list the stock first. */
  stockFirst: new Set<string>(),
}));

vi.mock('@/lib/server/redis', () => ({
  redis: {
    smembers: async (k: string) => [...(H.sets.get(k) ?? [])],
    sadd: async (k: string, ...m: string[]) => {
      const s = H.sets.get(k) ?? new Set<string>();
      m.forEach((x) => s.add(x));
      H.sets.set(k, s);
      return m.length;
    },
    srem: async (k: string, ...m: string[]) => {
      m.forEach((x) => H.sets.get(k)?.delete(x));
      return m.length;
    },
    del: async () => 1,
    get: async () => null,
    set: async () => 'OK',
    incr: async () => 1,
    expire: async () => 1,
  },
}));
vi.mock('@/lib/server/sharedSecret', () => ({ cronAuthorized: () => true }));
vi.mock('@/lib/alerts/telegram', () => ({
  sendTelegramMessage: vi.fn(async (_c: string, text: string) => void H.sent.push(text)),
  sendTelegramMessageOk: vi.fn(async (_c: string, text: string) => {
    const ok = text.length <= 4096 && (H.accept ? H.accept(text, H.calls++) : H.delivered);
    if (ok) H.sent.push(text);
    return ok;
  }),
}));
vi.mock('@/lib/stocks/stockDirectory', () => ({ saveDirectoryPools: vi.fn(async () => {}) }));
vi.mock('@/lib/market/liquidityBar', () => ({ computeLiquidBar: async () => null }));
vi.mock('@/lib/market/openLeaderboard', () => ({ refreshOpenLeaderboard: async () => null }));
vi.mock('@/lib/market/openGapsStore', () => ({ refreshOpenGaps: async () => null }));
vi.mock('@/lib/stocks/coinbaseIcons', () => ({
  iconAlert: () => null,
  iconLoadProblem: async () => null,
  iconsFromList: () => ({}),
  probeSample: () => [],
}));
const A = (n: number) => `0xb2${String(n).padStart(38, '0')}`;
const ONE = [{ symbol: 'HTZc', name: 'Hertz Global Holdings, Inc.', contract_address: A(1) }];
vi.mock('@/lib/stocks/coinbaseStockList', async (orig) => ({
  ...(await orig<typeof import('../lib/stocks/coinbaseStockList')>()),
  fetchCoinbaseStockList: async () => H.list,
}));
vi.mock('@/lib/stocks/coinbaseListGuard', () => ({
  checkCoinbaseList: async (raw: unknown) => ({ saved: true, alerts: [], toSend: [], staleReport: null, useList: raw }),
  recordGuardAlerts: async () => {},
}));
vi.mock('@/lib/stocks/discovery', async (orig) => ({
  ...(await orig<typeof import('../lib/stocks/discovery')>()),
  // Under the $50k steady-check line by default, so no chain reads.
  verifyCandidate: async (symbol: string, tokenAddress: `0x${string}`) =>
    H.stockFirst.has(symbol)
      ? { symbol, tokenAddress, depthUsd: null, poolAddress: '0x0000000000000000000000000000000000000002', snippet: null, stock: null, stockFirstOnly: true }
      : {
    symbol,
    tokenAddress,
    depthUsd: H.depth,
    poolAddress: '0x0000000000000000000000000000000000000001',
    snippet: '{ … }',
    stock: { symbol, cashTicker: symbol.replace(/c$/, '') },
  },
  checkPoolPrice: async () => H.price,
  recentWindowStart: async () => 1n,
  lowestRecentDepthUsd: async () => H.depth,
}));

import { NextRequest } from 'next/server';
import { GET } from '../app/api/cron/discover-tokens/route';

const run = async () => (await GET(new NextRequest('https://afterbook.app/api/cron/discover-tokens'))).json();

describe('discover-tokens digest delivery', () => {
  beforeEach(() => {
    vi.stubEnv('TELEGRAM_ADMIN_CHAT_ID', '1');
    H.sets.clear();
    H.sent = [];
    H.delivered = true;
    H.accept = null;
    H.calls = 0;
    H.list = ONE;
    H.depth = 40_000;
    H.price = { kind: 'ok', poolUsd: 1, stockUsd: 1 };
    H.stockFirst = new Set();
  });

  it('leaves the tokens unreported when Telegram refuses the digest, and reports them on the next run', async () => {
    H.delivered = false;
    const first = await run();
    expect(first).toMatchObject({ ok: false, reason: 'digest not delivered' });
    expect(H.sets.get('discover:notified')).toBeUndefined();

    H.delivered = true;
    const second = await run();
    expect(second).toMatchObject({ ok: true, reported: 1 });
    expect(H.sent.some((t) => t.includes('HTZc'))).toBe(true);
    expect([...(H.sets.get('discover:notified') ?? [])]).toEqual(['HTZc']);

    // Reported once: a third run has nothing new.
    H.sent = [];
    expect(await run()).toMatchObject({ ok: true, reported: 0 });
    expect(H.sent).toEqual([]);
  });

  // 150 new pools: about 9,000 characters, which Telegram would refuse as one message every day.
  const MANY = Array.from({ length: 150 }, (_, i) => ({ symbol: `T${String(i).padStart(3, '0')}c`, name: `Test Company Number ${i}, Incorporated`, contract_address: A(100 + i) }));

  it('splits a long digest so every part is accepted, and marks every token', async () => {
    H.list = MANY;
    const res = await run();
    expect(res).toMatchObject({ ok: true, reported: 150 });
    expect(res.messages).toBeGreaterThan(1);
    expect(H.sent.length).toBe(res.messages);
    expect(H.sets.get('discover:notified')?.size).toBe(150);
  });

  it('marks only the tokens in the parts Telegram accepted, and sends the rest on the next run', async () => {
    H.list = MANY;
    H.accept = (_t, n) => n !== 1; // the second message fails
    const first = await run();
    expect(first).toMatchObject({ ok: false, reason: 'digest partly delivered' });
    const marked = new Set(H.sets.get('discover:notified'));
    expect(marked.size).toBeGreaterThan(0);
    expect(marked.size).toBeLessThan(150);
    const delivered = H.sent.join('\n');
    for (const s of marked) expect(delivered).toContain(`${s} — `);

    H.accept = null;
    H.sent = [];
    const second = await run();
    expect(second).toMatchObject({ ok: true, reported: 150 - marked.size });
    expect(H.sets.get('discover:notified')!.size).toBe(150);
    for (const s of marked) expect(H.sent.join('\n')).not.toContain(`${s} — `);
  });

  // HTZc on 2026-12-21: $1.23M of "depth" at $21.3M a share (Hertz at $0.99), about $1 of USDC.
  it('treats a pool with almost no USDC as unreadable: no snippet, shown as not real, and out of the liquid set', async () => {
    H.depth = 1_232_588;
    H.price = { kind: 'thinUsdc', poolUsd: 21_327_059, stockUsd: 0.99, usdcUsd: 1, totalUsd: 1_232_588 } as never;
    H.sets.set('discover:liquid', new Set(['HTZc', 'TTWOc']));
    const res = await run();
    expect(res).toMatchObject({ ok: true, reported: 1, snippets: 0 });
    const digest = H.sent.join('\n');
    expect(digest).toContain('HTZc — Hertz Global Holdings, Inc. — depth unreadable (only $1.00 of USDC in a pool reading $1.23M, priced at $21.33M a share against $0.99: depth not real)');
    expect(digest).not.toContain('Ready-to-paste');
    expect([...H.sets.get('discover:liquid')!]).toEqual(['TTWOc']);
  });

  it('keeps the depth of a pool priced far from Yahoo but holding real USDC, with no snippet and a note to check the ticker', async () => {
    H.depth = 1_000_000;
    H.price = { kind: 'mismatch', poolUsd: 45, stockUsd: 300, usdcUsd: 400_000, totalUsd: 1_000_000 } as never;
    H.sets.set('discover:liquid', new Set(['HTZc']));
    const res = await run();
    expect(res).toMatchObject({ ok: true, reported: 1, snippets: 0 });
    expect(H.sent.join('\n')).toContain(
      "HTZc — Hertz Global Holdings, Inc. — $1.00M depth (pool prices it at $45.00 a share against $300.00 for HTZ on Yahoo: check the pool's price and that the ticker is this company; no snippet)",
    );
    expect([...H.sets.get('discover:liquid')!]).toEqual(['HTZc']);
  });

  it('gives no snippet when the stock\'s own price can\'t be read', async () => {
    H.depth = 1_000_000;
    H.price = { kind: 'unknown', reason: 'price' };
    const res = await run();
    expect(res).toMatchObject({ ok: true, reported: 1, snippets: 0 });
    expect(H.sent.join('\n')).toContain("$1.00M depth (the stock's own price couldn't be read, so no snippet)");
  });

  it("keeps a pool whose balances couldn't be read in the liquid set, with no snippet", async () => {
    H.depth = 1_000_000;
    H.price = { kind: 'unknown', reason: 'reserves' };
    H.sets.set('discover:liquid', new Set(['HTZc']));
    const res = await run();
    expect(res).toMatchObject({ ok: true, reported: 1, snippets: 0 });
    expect(H.sent.join('\n')).toContain("$1.00M depth (the pool couldn't be read, so no snippet)");
    expect([...H.sets.get('discover:liquid')!]).toEqual(['HTZc']);
  });

  it('counts a token with only stock-first pools apart from those with no pool', async () => {
    H.list = [...ONE, { symbol: 'ABCc', name: 'Abc', contract_address: A(2) }, { symbol: 'XYZc', name: 'Xyz', contract_address: A(3) }];
    H.stockFirst = new Set(['ABCc']);
    await run();
    expect(H.sent.join('\n')).toContain("0 others have no pool yet (checked again daily); 1 has a pool listing the stock before USDC, which this check can't read yet.");
  });

  it('still sends a snippet for a deep pool priced like the stock', async () => {
    H.depth = 1_000_000;
    H.price = { kind: 'ok', poolUsd: 41, stockUsd: 40 };
    const res = await run();
    expect(res).toMatchObject({ ok: true, reported: 1, snippets: 1 });
    expect(H.sent.some((t) => t.startsWith('Ready-to-paste STOCKS entry for HTZc'))).toBe(true);
  });
});
