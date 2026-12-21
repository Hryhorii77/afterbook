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
  // Under the $50k steady-check line, so no chain reads.
  verifyCandidate: async (symbol: string, tokenAddress: `0x${string}`) => ({
    symbol,
    tokenAddress,
    depthUsd: 40_000,
    poolAddress: '0x0000000000000000000000000000000000000001',
    snippet: '{ … }',
    stock: { symbol },
  }),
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
});
