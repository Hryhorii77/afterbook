import { describe, expect, it, vi, beforeEach } from 'vitest';
import { toPublicTape } from '../lib/market/publicTape';
import type { TapeResult } from '../lib/market/tape';

// History samples carry the pool's depth since 2026-12-02 (agents' feedback), in the same one Redis write; older
// samples (`ts:basisBp`) still read. The public tape flags thin pools.
const store = vi.hoisted(() => ({ members: [] as string[] }));
vi.mock('../lib/server/redis', () => ({
  redis: {
    zadd: async (_k: string, m: { member: string }) => void store.members.push(m.member),
    zremrangebyscore: async () => 0,
    zrange: async () => store.members,
  },
}));

describe('history samples with depth', () => {
  beforeEach(() => {
    store.members = [];
  });
  it('writes ts:basisBp:depthUsd and reads old and new members alike', async () => {
    const { recordSample, getHistory } = await import('../lib/market/history');
    await recordSample('NVDAc', 4.4, 1_800_000_000_000, 1_790_160.4);
    await recordSample('MUc', -2, 1_800_000_000_000, null);
    expect(store.members).toEqual(['1800000000000:4.40:1790160', '1800000000000:-2.00']);
    store.members.push('1700000000000:3.10', 'junk', '1:2:3:4', '1:x');
    expect(await getHistory('NVDAc', 0)).toEqual([
      { ts: 1_800_000_000_000, basisBp: 4.4, depthUsd: 1_790_160 },
      { ts: 1_800_000_000_000, basisBp: -2 },
      { ts: 1_700_000_000_000, basisBp: 3.1 },
    ]);
  });
});

describe('public tape thinPool', () => {
  it('true under $250k or when the depth is unknown', () => {
    const row = (symbol: string, depthUsd: number | null) => ({ symbol, cashLastUsd: 100, onchainMidUsd: 99, basisBp: -100, depthUsd }) as unknown as TapeResult['rows'][number];
    const t = toPublicTape({ rows: [row('NVDAc', 1_790_160), row('BILIc', 0), row('ULc', null), row('X', 250_000)], fetchedAt: 0, session: { state: 'open', label: 'Open', nyTime: '10:00' } } as unknown as TapeResult);
    expect(t.rows.map((r) => [r.symbol, r.thinPool])).toEqual([['NVDAc', false], ['BILIc', true], ['ULc', true], ['X', false]]);
  });
});
