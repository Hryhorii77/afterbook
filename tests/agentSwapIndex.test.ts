// Agent swaps counted from the chain (2026-12-17): every paid build is noted; the cron, once the swap's 2-minute window
// has closed, finds the wallet's transfers of the spent token in it and hands each transaction to logSwap (the same
// check a reported hash gets). Redis and the chain are faked; logSwap is a stub.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ z: new Map<string, number>(), removed: [] as string[], zrangeFails: false }));
vi.mock('server-only', () => ({}));
vi.mock('../lib/server/redis', () => ({
  redis: {
    zadd: async (_k: string, { score, member }: { score: number; member: string }) => void fx.z.set(member, score),
    zrange: async (_k: string, _min: number, max: number, o: { count: number }) => {
      if (fx.zrangeFails) throw new Error('redis down');
      return [...fx.z.entries()].filter(([, sc]) => sc <= max).sort((a, b) => a[1] - b[1]).slice(0, o.count).map(([m]) => m);
    },
    zrem: async (_k: string, m: string) => void (fx.removed.push(m), fx.z.delete(m)),
  },
}));
vi.mock('../lib/swap/swapLog', () => ({ logSwap: async () => ({ ok: false, reason: 'stub' }) }));

import { indexAgentSwaps, notePendingAgentSwap, findCandidateTxs, type PendingAgentSwap } from '../lib/swap/agentSwapIndex';

const A = '0x00000000000000000000000000000000000000A1' as const;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as const;
const NOW = 1_800_000_000_000;
const entry = (deadlineMs: number): PendingAgentSwap => ({ account: A, tokenIn: USDC, builtAtMs: deadlineMs - 120_000, deadlineMs });
const SWAP = ('0x' + 'a'.repeat(64)) as `0x${string}`;
const FEE = ('0x' + 'b'.repeat(64)) as `0x${string}`;
// logSwap as it answers: the swap is counted, the fee payment refused.
const log = vi.fn(async (h: `0x${string}`) => (h === SWAP ? { ok: true as const, records: [{}] as never[], duplicate: false } : { ok: false as const, reason: 'not a swap through the Afterbook router' }));

beforeEach(() => {
  fx.z = new Map();
  fx.removed = [];
  fx.zrangeFails = false;
  log.mockClear();
});

describe('notePendingAgentSwap', () => {
  it('notes the build by its deadline, addresses lower-cased', async () => {
    await notePendingAgentSwap(entry(NOW));
    const [[member, score]] = [...fx.z.entries()];
    expect(score).toBe(NOW);
    expect(JSON.parse(member)).toMatchObject({ account: A.toLowerCase(), tokenIn: USDC.toLowerCase() });
  });
});

describe('indexAgentSwaps', () => {
  it('handles only entries whose window closed over a minute ago; counts the swap, not the fee payment; removes them', async () => {
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    await notePendingAgentSwap(entry(NOW - 10_000)); // too fresh: left for the next run
    const find = vi.fn(async () => [FEE, SWAP]);
    expect(await indexAgentSwaps(NOW, { find, log })).toEqual({ checked: 1, counted: 1, failed: 0 });
    expect(log.mock.calls.map((c) => c[0])).toEqual([FEE, SWAP]);
    expect(fx.z.size).toBe(1);
  });
  it('a swap the agent already reported is a duplicate in logSwap and is not counted twice', async () => {
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    const dup = vi.fn(async () => ({ ok: true as const, records: [{}] as never[], duplicate: true }));
    expect(await indexAgentSwaps(NOW, { find: async () => [SWAP], log: dup })).toMatchObject({ checked: 1, counted: 0 });
  });
  it('a failed chain read keeps the entry for the next run, and gives up after 90 minutes', async () => {
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    const broken = async () => { throw new Error('rpc down'); };
    expect(await indexAgentSwaps(NOW, { find: broken, log })).toMatchObject({ checked: 1, failed: 1 });
    expect(fx.z.size).toBe(1);
    expect(await indexAgentSwaps(NOW + 90 * 60_000, { find: broken, log })).toMatchObject({ failed: 1 });
    expect(fx.z.size).toBe(0);
  });
  it('a malformed entry is dropped; Redis down is a quiet empty run', async () => {
    fx.z.set('{"account":"nope"}', NOW - 5 * 60_000);
    expect(await indexAgentSwaps(NOW, { find: async () => [SWAP], log })).toEqual({ checked: 0, counted: 0, failed: 0 });
    expect(fx.z.size).toBe(0);
    fx.zrangeFails = true;
    expect(await indexAgentSwaps(NOW, { find: async () => [SWAP], log })).toEqual({ checked: 0, counted: 0, failed: 0 });
  });
});

describe('findCandidateTxs', () => {
  it('looks for the token leaving the wallet from 30 s before the build to 30 s after the deadline, at the measured block time', async () => {
    const headMs = NOW;
    let asked: { address: string; args: { from: string }; fromBlock: bigint; toBlock: bigint } | null = null;
    const client = {
      getBlock: async (o?: { blockNumber: bigint }) => (o ? { number: o.blockNumber, timestamp: BigInt((headMs - 2_000_000) / 1000) } : { number: BigInt(10_000_000), timestamp: BigInt(headMs / 1000) }),
      getLogs: async (q: typeof asked) => ((asked = q), [{ transactionHash: SWAP }, { transactionHash: SWAP }, { transactionHash: FEE }]),
    };
    const e = entry(headMs - 60_000); // built 3 minutes ago, deadline 1 minute ago; 200 ms blocks
    expect(await findCandidateTxs(e, client as never)).toEqual([SWAP, FEE]);
    expect(asked!.address).toBe(USDC);
    expect(asked!.args.from.toLowerCase()).toBe(A.toLowerCase());
    expect(asked!.fromBlock).toBe(BigInt(10_000_000 - (180_000 + 30_000) / 200));
    expect(asked!.toBlock).toBe(BigInt(10_000_000 - (60_000 - 30_000) / 200));
  });
});
