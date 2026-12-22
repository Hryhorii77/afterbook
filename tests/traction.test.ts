import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ unstable_cache: (f: unknown) => f }));
import { summarizeSwaps, type SwapRecord } from '../lib/swap/swapLog';
import { testWalletIds, walletId } from '../lib/swap/testWallets';

// The traction numbers leave Afterbook's own test wallets out, say how much they left out, and list the newest
// agent-link swaps by hash without the wallet.
const OWNER = '0x9b3F205E43dc9FcC1cc2Fe6d9dCD0357769A6Bae';
const OTHER_TEST = '0x00000000000000000000000000000000000000aa';
const rec = (wallet: string, usd: number, source: SwapRecord['source'], at = 1, hash = `0x${at.toString(16).padStart(64, '0')}`): SwapRecord => ({
  hash, at, symbol: 'NVDAc', side: 'buy', usd, feeBps: 0, feeUsd: 0, wallet: walletId(wallet), source,
});

describe('test wallets', () => {
  it('always include the owner’s wallet, and take addresses or wallet ids from the env, ignoring junk', () => {
    expect(testWalletIds('').has(walletId(OWNER))).toBe(true);
    expect(testWalletIds(OWNER.toLowerCase()).size).toBe(1);
    const ids = testWalletIds(` ${OTHER_TEST} , ABCDEF0123456789, nope, 0x12 `);
    expect(ids.has(walletId(OTHER_TEST))).toBe(true);
    expect(ids.has('abcdef0123456789')).toBe(true);
    expect(ids.size).toBe(3);
  });
});

describe('traction numbers', () => {
  const records = [
    rec(OWNER, 100, 'stock', 1),
    rec(OTHER_TEST, 50, 'agent', 2),
    rec('0x1111111111111111111111111111111111111111', 20, 'agent', 3, `0x${'3'.repeat(64)}:1`),
    rec('0x1111111111111111111111111111111111111111', 30, 'plan', 4),
    rec('0x2222222222222222222222222222222222222222', 40, 'stock', 5),
    rec('0x3333333333333333333333333333333333333333', 15, 'telegram', 6),
  ];
  const ids = testWalletIds(OTHER_TEST);

  it('leave test wallets out and report what was left out', () => {
    const s = summarizeSwaps(records, 30, ids);
    expect([s.swaps, s.volumeUsd, s.traders]).toEqual([4, 105, 3]);
    expect(s.testsLeftOut).toEqual({ swaps: 2, volumeUsd: 150 });
    expect(s.bySource.agent).toEqual({ swaps: 1, volumeUsd: 20, traders: 1 });
    // A Telegram /plan link's swap is its own source, never an agent's (owner, 2026-11-22).
    expect(s.bySource.telegram).toEqual({ swaps: 1, volumeUsd: 15, traders: 1 });
    expect(s.recentAgentLinkSwaps.map((r) => r.usd)).toEqual([20]);
    expect(s.bySource.stock.swaps).toBe(1);
  });

  it('include them only when asked', () => {
    const s = summarizeSwaps(records, 30, ids, true);
    expect([s.swaps, s.testsLeftOut]).toEqual([6, null]);
  });

  it('list agent-link swaps newest first, by transaction hash, with no wallet', () => {
    const s = summarizeSwaps(records, 30, ids);
    expect(s.recentAgentLinkSwaps).toEqual([{ hash: `0x${'3'.repeat(64)}`, at: 3, symbol: 'NVDAc', side: 'buy', usd: 20 }]);
    expect(JSON.stringify(s.recentAgentLinkSwaps)).not.toContain('wallet');
  });
});

describe('latest agent swaps on /traction (2026-12-17)', () => {
  it("x402 swaps only, test wallets out, newest first, at most n, a smart account's id cut to its transaction", async () => {
    const { latestAgentSwaps } = await import('../lib/swap/traction');
    const A = '0x4444444444444444444444444444444444444444';
    const records = [
      rec(A, 10, 'x402', 5),
      rec(A, 20, 'x402', 9, `0x${'9'.repeat(64)}:2`),
      rec(OTHER_TEST, 99, 'x402', 8),
      rec(A, 30, 'agent', 7),
      rec(A, 40, 'x402', 1),
      rec(A, 50, 'x402', 6, 'not-a-hash'),
    ];
    const rows = latestAgentSwaps(records, testWalletIds(OTHER_TEST), 2);
    expect(rows).toEqual([
      { at: 9, symbol: 'NVDAc', side: 'buy', usd: 20, tx: `0x${'9'.repeat(64)}` },
      { at: 5, symbol: 'NVDAc', side: 'buy', usd: 10, tx: `0x${(5).toString(16).padStart(64, '0')}` },
    ]);
    expect(JSON.stringify(rows)).not.toContain('wallet');
  });
});

describe('new and returning wallets (2026-12-22)', () => {
  const DAY = 86_400_000;
  const NOW = 100 * DAY;
  const [A, B, C] = ['0x4444444444444444444444444444444444444444', '0x5555555555555555555555555555555555555555', '0x6666666666666666666666666666666666666666'];
  const ago = (d: number) => NOW - d * DAY;
  const count = async (records: SwapRecord[]) => (await import('../lib/swap/traction')).walletCounts(records, testWalletIds(OTHER_TEST), NOW);

  it('new: first swap in the last 30 days, however many since; returning: first swap before them', async () => {
    const w = await count([
      rec(A, 1, 'stock', ago(20)),
      rec(A, 1, 'stock', ago(2)), // new, and came back
      rec(B, 1, 'plan', ago(45)),
      rec(B, 1, 'stock', ago(1)), // returning
      rec(C, 1, 'stock', ago(40)), // not active in the 30 days
    ]);
    expect(w.people).toEqual({ month: { wallets: 2, new: 1, returning: 1 }, all: { wallets: 3, cameBack: 2 } });
    expect(w.agents).toEqual({ month: { wallets: 0, new: 0, returning: 0 }, all: { wallets: 0, cameBack: 0 } });
  });

  it('several swaps in one day, such as a basket, are not a return', async () => {
    const w = await count([rec(A, 1, 'basket', ago(3)), rec(A, 1, 'basket', ago(3) + 1), rec(A, 1, 'stock', ago(3) + DAY - 1)]);
    expect(w.people).toEqual({ month: { wallets: 1, new: 1, returning: 0 }, all: { wallets: 1, cameBack: 0 } });
  });

  it('a swap exactly 30 days ago is inside the 30 days', async () => {
    expect((await count([rec(A, 1, 'stock', ago(30))])).people.month).toEqual({ wallets: 1, new: 1, returning: 0 });
    expect((await count([rec(A, 1, 'stock', ago(30) - 1), rec(A, 1, 'stock', ago(0))])).people.month).toEqual({ wallets: 1, new: 0, returning: 1 });
  });

  it("an agent signs with its own wallet; a plan link, Telegram, or an old record with no source is a person's", async () => {
    const old = { ...rec(C, 1, 'stock', ago(5)), source: undefined } as unknown as SwapRecord;
    const w = await count([rec(A, 1, 'x402', ago(2)), rec(B, 1, 'agent', ago(2)), rec(B, 1, 'telegram', ago(1)), old]);
    expect([w.people.month.wallets, w.agents.month.wallets]).toEqual([2, 1]);
  });

  it('a wallet in both groups is judged in each by that group alone', async () => {
    const w = await count([rec(A, 1, 'stock', ago(50)), rec(A, 1, 'x402', ago(2))]);
    expect(w.people).toEqual({ month: { wallets: 0, new: 0, returning: 0 }, all: { wallets: 1, cameBack: 0 } });
    expect(w.agents).toEqual({ month: { wallets: 1, new: 1, returning: 0 }, all: { wallets: 1, cameBack: 0 } });
  });

  it('leaves test wallets out', async () => {
    const w = await count([rec(OWNER, 1, 'stock', ago(2)), rec(OTHER_TEST, 1, 'x402', ago(2))]);
    expect([w.people.all.wallets, w.agents.all.wallets]).toEqual([0, 0]);
  });
});
