// Agent swaps counted from the chain (2026-12-17): every paid build is noted; the cron, once the swap's 2-minute window
// has closed, finds the wallet's transfers of the spent token in it and hands each transaction to logSwap (the same
// check a reported hash gets). Redis and the chain are faked; logSwap is a stub.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ z: new Map<string, number>(), removed: [] as string[], zrangeFails: false, parsed: false }));
vi.hoisted(() => { process.env.X402_PAYOUT_ADDRESS = '0x00000000000000000000000000000000000000Fe'; });
vi.mock('server-only', () => ({}));
vi.mock('../lib/server/redis', () => ({
  redis: {
    zadd: async (_k: string, { score, member }: { score: number; member: string }) => void fx.z.set(member, score),
    zrange: async (_k: string, _min: number, max: number, o: { count: number }) => {
      if (fx.zrangeFails) throw new Error('redis down');
      return [...fx.z.entries()].filter(([, sc]) => sc <= max).sort((a, b) => a[1] - b[1]).slice(0, o.count).map(([m]) => (fx.parsed ? JSON.parse(m) : m)); // Upstash returns JSON members already parsed
    },
    zrem: async (_k: string, m: unknown) => { const k = typeof m === 'string' ? m : JSON.stringify(m); fx.removed.push(k); return fx.z.delete(k) ? 1 : 0; },
    zremrangebyscore: async (_k: string, _min: number, max: number) => {
      for (const [m, sc] of [...fx.z.entries()]) if (sc <= max) fx.z.delete(m);
    },
  },
}));
vi.mock('../lib/swap/swapLog', () => ({ logSwap: async () => ({ ok: false, reason: 'stub' }) }));

import { indexAgentSwaps, notePendingAgentSwap, findCandidateTxs, readChainClock, type PendingAgentSwap } from '../lib/swap/agentSwapIndex';

const clock = async () => ({ headNumber: BigInt(1), headMs: NOW, msPerBlock: 200 });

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
  fx.parsed = false;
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
    expect(await indexAgentSwaps(NOW, { find, log, clock })).toEqual({ checked: 1, counted: 1, failed: 0 });
    expect(log.mock.calls.map((c) => c[0])).toEqual([FEE, SWAP]);
    expect(fx.z.size).toBe(1);
  });
  it('a swap the agent already reported is a duplicate in logSwap and is not counted twice', async () => {
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    const dup = vi.fn(async () => ({ ok: true as const, records: [{}] as never[], duplicate: true }));
    expect(await indexAgentSwaps(NOW, { find: async () => [SWAP], log: dup, clock })).toMatchObject({ checked: 1, counted: 0 });
  });
  it('a failed chain read keeps the entry for the next run, and gives up after 90 minutes', async () => {
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    const broken = async () => { throw new Error('rpc down'); };
    expect(await indexAgentSwaps(NOW, { find: broken, log, clock })).toMatchObject({ checked: 1, failed: 1 });
    expect(fx.z.size).toBe(1);
    expect(await indexAgentSwaps(NOW + 90 * 60_000, { find: broken, log, clock })).toMatchObject({ checked: 0 });
    expect(fx.z.size).toBe(0); // past 90 minutes: dropped by the run's one ZREMRANGEBYSCORE, never looked up
  });
  it('an entry is removed before its lookup, so a run cut short (no catch) never leaves it blocking later runs', async () => {
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    let sizeDuringLookup = -1;
    await indexAgentSwaps(NOW, { find: async () => ((sizeDuringLookup = fx.z.size), []), log, clock });
    expect(sizeDuringLookup).toBe(0);
  });
  it('stops starting new entries after its 20 s budget', async () => {
    for (let i = 0; i < 3; i++) await notePendingAgentSwap(entry(NOW - (5 + i) * 60_000));
    let t = 0;
    const r = await indexAgentSwaps(NOW, { find: async () => ((t += 15_000), []), log, clock, elapsed: () => t });
    expect(r.checked).toBe(2);
    expect(fx.z.size).toBe(1);
  });
  it('a malformed entry is dropped; Redis down is a quiet empty run', async () => {
    fx.z.set('{"account":"nope"}', NOW - 5 * 60_000);
    expect(await indexAgentSwaps(NOW, { find: async () => [SWAP], log, clock })).toEqual({ checked: 0, counted: 0, failed: 0 });
    expect(fx.z.size).toBe(0);
    fx.zrangeFails = true;
    expect(await indexAgentSwaps(NOW, { find: async () => [SWAP], log, clock })).toEqual({ checked: 0, counted: 0, failed: 0 });
  });
});

describe('indexAgentSwaps, review of #304', () => {
  it('reads members Upstash returns already parsed, and removes them', async () => {
    fx.parsed = true;
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    expect(await indexAgentSwaps(NOW, { find: async () => [SWAP], log, clock })).toEqual({ checked: 1, counted: 1, failed: 0 });
    expect(fx.z.size).toBe(0);
  });
  it('a malformed parsed member, or one built after its deadline, is dropped without a lookup and never stops the run', async () => {
    fx.parsed = true;
    fx.z.set(JSON.stringify({ account: null, tokenIn: 5 }), NOW - 6 * 60_000);
    fx.z.set(JSON.stringify({ ...entry(NOW - 5 * 60_000), account: A.toLowerCase(), tokenIn: USDC.toLowerCase(), builtAtMs: NOW }), NOW - 5 * 60_000);
    await notePendingAgentSwap(entry(NOW - 4 * 60_000));
    const find = vi.fn(async () => [SWAP]);
    expect(await indexAgentSwaps(NOW, { find, log, clock })).toEqual({ checked: 1, counted: 1, failed: 0 });
    expect(find).toHaveBeenCalledTimes(1);
    expect(fx.z.size).toBe(0);
  });
  it('logSwap throwing (a node or Redis error) puts the entry back for the next run', async () => {
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    const throws = vi.fn(async () => { throw new Error('receipt timeout'); });
    expect(await indexAgentSwaps(NOW, { find: async () => [FEE, SWAP], log: throws as never, clock })).toMatchObject({ checked: 1, failed: 1 });
    expect(throws).toHaveBeenCalledTimes(2);
    expect(fx.z.size).toBe(1);
  });
  it('running out of time part way through an entry puts it back', async () => {
    await notePendingAgentSwap(entry(NOW - 5 * 60_000));
    let t = 0;
    const slow = vi.fn(async (h: `0x${string}`) => ((t = 31_000), log(h)));
    expect(await indexAgentSwaps(NOW, { find: async () => [FEE, SWAP], log: slow, clock, elapsed: () => t })).toMatchObject({ failed: 1, counted: 0 });
    expect(slow).toHaveBeenCalledTimes(1);
    expect(fx.z.size).toBe(1);
  });
});

describe('findCandidateTxs', () => {
  it('measures the block time once; looks from 30 s before the build to 30 s after the deadline; leaves x402 fees out; at most 5 transactions', async () => {
    const headMs = NOW;
    let asked: { address: string; args: { from: string }; fromBlock: bigint; toBlock: bigint } | null = null;
    const hashes = Array.from({ length: 8 }, (_, i) => (`0x${String(i).repeat(64)}`) as `0x${string}`);
    const client = {
      getBlock: async (o?: { blockNumber: bigint }) => (o ? { number: o.blockNumber, timestamp: BigInt((headMs - 2_000_000) / 1000) } : { number: BigInt(10_000_000), timestamp: BigInt(headMs / 1000) }),
      getLogs: async (q: typeof asked) => (
        (asked = q),
        [
          ...['0x' + 'c'.repeat(64), '0x' + 'd'.repeat(64)].map((transactionHash) => ({ transactionHash, args: { to: '0x00000000000000000000000000000000000000fE' } })), // x402 fees: left out before the cap
          ...[SWAP, SWAP, FEE, ...hashes].map((transactionHash) => ({ transactionHash, args: { to: '0x00000000000000000000000000000000000000b0' } })),
        ]
      ),
    };
    const c = await readChainClock(client as never);
    expect(c.msPerBlock).toBe(200);
    const e = entry(headMs - 60_000); // built 3 minutes ago, deadline 1 minute ago
    expect(await findCandidateTxs(e, c, client as never)).toEqual([SWAP, FEE, ...hashes.slice(0, 3)]);
    expect(asked!.address).toBe(USDC);
    expect(asked!.args.from.toLowerCase()).toBe(A.toLowerCase());
    expect(asked!.fromBlock).toBe(BigInt(10_000_000 - (180_000 + 30_000) / 200));
    expect(asked!.toBlock).toBe(BigInt(10_000_000 - (60_000 - 30_000) / 200));
  });
});
