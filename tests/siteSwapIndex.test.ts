// People's swaps found onchain when the page was gone before it could report them (a real NVDAc sale, 2026-12-29). Redis and
// the chain are faked; logSwap is a stub that counts a transaction once, as the real one does.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Received, ReceivedQuery } from '../lib/swap/siteSwapIndex';

const fx = vi.hoisted(() => ({ z: new Map<string, number>(), store: new Map<string, unknown>(), calls: [] as string[], down: false }));
vi.mock('../lib/server/redis', () => ({
  redis: {
    zrange: async (_k: string, _min: number, max: number, o: { count: number }) => {
      fx.calls.push('zrange');
      if (fx.down) throw new Error('redis down');
      return [...fx.z].filter(([, s]) => s <= max).sort((a, b) => a[1] - b[1]).slice(0, o.count).map(([m]) => m);
    },
    mget: async (...keys: string[]) => (fx.calls.push('mget'), keys.map((k) => fx.store.get(k) ?? null)),
    set: async (k: string, v: unknown) => (fx.calls.push('set'), void fx.store.set(k, v)),
    zrem: async (_k: string, ...m: string[]) => (fx.calls.push('zrem'), m.forEach((x) => fx.z.delete(x))),
  },
}));
vi.mock('../lib/swap/swapLog', () => ({ BUILDS_PENDING: 'swapbuild:pending', BUILT_KEY: (id: string) => `swapbuild:${id}`, BUILT_TTL_S: 7200, logSwap: vi.fn() }));
import { indexSiteSwaps } from '../lib/swap/siteSwapIndex';

const NOW = 1_800_000_000_000;
const HEAD = BigInt(1_000_000);
const clock = async () => ({ headNumber: HEAD, headMs: NOW, msPerBlock: 200 });
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;
/** A build `ago` minutes old, paying `account` at least `min` of `out`. */
const build = (id: string, account: string, ago: number, min = 100, out = USDC) => {
  fx.z.set(id, NOW - ago * 60_000);
  fx.store.set(`swapbuild:${id}`, { account, out, minRaw: String(min), builtAtMs: NOW - ago * 60_000, symbol: 'NVDAc', side: 'sell', feeBps: 0, amountInUsd: 1 });
};
const paid = (hash: `0x${string}`, account: string, value: number, ago = 1, token = USDC): Received => ({ hash, account, token, value: BigInt(value), blockNumber: HEAD - BigInt(ago * 300) });
const chain = (...all: Received[]) => vi.fn(async (q: ReceivedQuery) => all.filter((r) => q.accounts.some((a) => a.toLowerCase() === r.account) && q.tokens.some((t) => t.toLowerCase() === r.token) && r.blockNumber >= q.fromBlock && r.blockNumber <= q.toBlock));
/** Counts each transaction once and takes its builds out of the set, like logSwap. */
const logger = (builds: Record<string, string[]>) => {
  const seen = new Set<string>();
  return vi.fn(async (hash: string) => {
    if (!builds[hash]) return { ok: false as const, reason: 'not a swap Afterbook built' };
    const duplicate = seen.has(hash);
    seen.add(hash);
    builds[hash].forEach((id) => fx.z.delete(id));
    return { ok: true as const, records: builds[hash].map(() => ({})) as never[], duplicate };
  });
};

beforeEach(() => {
  fx.z.clear();
  fx.store.clear();
  fx.calls = [];
  fx.down = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('indexSiteSwaps', () => {
  it('counts a swap whose tab was closed after signing, once, however often the cron runs', async () => {
    build('sale', addr(1), 3);
    const [read, log] = [chain(paid(tx(1), addr(1), 101)), logger({ [tx(1)]: ['sale'] })];
    expect(await indexSiteSwaps(NOW, { read, log, clock })).toEqual({ open: 1, queries: 1, counted: 1, failed: 0 });
    expect(await indexSiteSwaps(NOW, { read, log, clock })).toEqual({ open: 0, queries: 0, counted: 0, failed: 0 });
    expect(log).toHaveBeenCalledTimes(1);
  });
  it('with nothing open costs one Redis request and no chain read', async () => {
    const at = vi.fn(clock);
    await indexSiteSwaps(NOW, { read: chain(), log: logger({}), clock: at });
    expect(fx.calls).toEqual(['zrange']);
    expect(at).not.toHaveBeenCalled();
  });
  it('asks once for a hundred open builds, not once for each', async () => {
    for (let i = 1; i <= 100; i++) build(`b${i}`, addr(i), 5);
    const read = chain();
    expect(await indexSiteSwaps(NOW, { read, log: logger({}), clock })).toMatchObject({ open: 100, queries: 1 });
    expect(fx.z.size).toBe(100); // still open: any of them can be signed until it expires
  });
  it('never asks for more tokens at once than the node allows', async () => {
    for (let i = 1; i <= 25; i++) build(`b${i}`, addr(i), 5, 1, addr(1000 + i));
    const read = chain();
    await indexSiteSwaps(NOW, { read, log: logger({}), clock });
    expect(read.mock.calls.map(([q]) => q.tokens.length)).toEqual([10, 10, 5]);
  });
  it('leaves a build under a minute old to the browser', async () => {
    build('fresh', addr(1), 0.5);
    expect(await indexSiteSwaps(NOW, { read: chain(), log: logger({}), clock })).toMatchObject({ open: 0, queries: 0 });
    expect(fx.z.size).toBe(1);
  });
  it('a build never signed, or whose swap failed, is dropped once it has expired', async () => {
    build('unsigned', addr(1), 26);
    build('open', addr(2), 20);
    const log = logger({});
    await indexSiteSwaps(NOW, { read: chain(), log, clock });
    expect([...fx.z.keys()]).toEqual(['open']);
    expect(log).not.toHaveBeenCalled();
  });
  it('a one-signature basket is looked at once, and all its swaps are counted', async () => {
    build('a', addr(1), 5, 10, addr(1001));
    build('b', addr(1), 5, 10, addr(1002));
    const log = logger({ [tx(1)]: ['a', 'b'] });
    expect(await indexSiteSwaps(NOW, { read: chain(paid(tx(1), addr(1), 11, 1, addr(1001)), paid(tx(1), addr(1), 12, 1, addr(1002))), log, clock })).toMatchObject({ counted: 2 });
    expect(log).toHaveBeenCalledTimes(1);
  });
  it('adds up a split route’s transfers, and leaves out what is under the swap’s minimum or before its build', async () => {
    build('sale', addr(1), 5, 100);
    const log = logger({ [tx(2)]: ['sale'] });
    await indexSiteSwaps(NOW, { read: chain(paid(tx(1), addr(1), 99), paid(tx(2), addr(1), 60), paid(tx(2), addr(1), 45), paid(tx(3), addr(1), 500, 9)), log, clock });
    expect(log.mock.calls.map(([h]) => h)).toEqual([tx(2)]);
  });
  it('a failed read or a failed check keeps the build, also past its expiry, for the next run', async () => {
    build('old', addr(1), 26);
    const broken = async () => Promise.reject(new Error('rpc down'));
    expect(await indexSiteSwaps(NOW, { read: broken, log: logger({}), clock })).toMatchObject({ failed: 1 });
    expect(fx.z.size).toBe(1);
    await indexSiteSwaps(NOW, { read: chain(paid(tx(1), addr(1), 100)), log: broken as never, clock });
    expect(fx.z.size).toBe(1);
    expect(await indexSiteSwaps(NOW, { read: chain(paid(tx(1), addr(1), 100)), log: logger({ [tx(1)]: ['old'] }), clock })).toMatchObject({ counted: 1 });
  });
  it('one wallet with too many transfers to read doesn’t hide the others’ swaps', async () => {
    for (let i = 1; i <= 4; i++) build(`b${i}`, addr(i), 5);
    const good = chain(paid(tx(4), addr(4), 100));
    const read = vi.fn(async (q: ReceivedQuery) => (q.accounts.some((a) => a.toLowerCase() === addr(1)) ? Promise.reject(new Error('too many results')) : good(q)));
    expect(await indexSiteSwaps(NOW, { read, log: logger({ [tx(4)]: ['b4'] }), clock })).toMatchObject({ counted: 1 });
    expect([...fx.z.keys()].sort()).toEqual(['b1', 'b2', 'b3']);
  });
  it('a busy address named by someone else can’t use up the run: wallets take turns, and what was refused isn’t checked again', async () => {
    build('busy', addr(1), 5);
    build('sale', addr(2), 4);
    const all = [...Array.from({ length: 40 }, (_, i) => paid(tx(100 + i), addr(1), 100, 3)), paid(tx(1), addr(2), 100)];
    const log = logger({ [tx(1)]: ['sale'] });
    expect(await indexSiteSwaps(NOW, { read: chain(...all), log, clock })).toMatchObject({ counted: 1 });
    expect(log.mock.calls.findIndex(([h]) => h === tx(1))).toBeLessThan(2);
    expect(log).toHaveBeenCalledTimes(11);
    await indexSiteSwaps(NOW, { read: chain(...all), log, clock });
    expect(new Set(log.mock.calls.map(([h]) => h)).size).toBe(21); // ten others, none twice
  });
  it('trades already logged don’t keep a wallet’s newest one waiting', async () => {
    build('unsigned', addr(1), 15);
    build('sale', addr(1), 2);
    const all = [...Array.from({ length: 10 }, (_, i) => paid(tx(100 + i), addr(1), 100, 10 - i / 2)), paid(tx(1), addr(1), 100)];
    const log = vi.fn(async (h: string) => (h === tx(1) ? { ok: true as const, records: [{}] as never[], duplicate: false } : { ok: true as const, records: [], duplicate: true }));
    expect(await indexSiteSwaps(NOW, { read: chain(...all), log, clock })).toMatchObject({ counted: 0 });
    expect(await indexSiteSwaps(NOW, { read: chain(...all), log, clock })).toMatchObject({ counted: 1 });
    expect(log).toHaveBeenCalledTimes(11);
  });
  it('a wallet found too busy to read is asked about last and alone from then on', async () => {
    for (let i = 1; i <= 8; i++) build(`b${i}`, addr(i), 5);
    const read = vi.fn(async (q: ReceivedQuery) => (q.accounts.some((a) => a.toLowerCase() === addr(1)) ? Promise.reject(new Error('too many results')) : []));
    await indexSiteSwaps(NOW, { read, log: logger({}), clock });
    read.mockClear();
    await indexSiteSwaps(NOW, { read, log: logger({}), clock });
    expect(read.mock.calls.map(([q]) => q.accounts.length)).toEqual([7, 1]);
    // Read again: an ordinary wallet from then on.
    await indexSiteSwaps(NOW, { read: chain(), log: logger({}), clock });
    const later = chain();
    await indexSiteSwaps(NOW, { read: later, log: logger({}), clock });
    expect(later.mock.calls.map(([q]) => q.accounts.length)).toEqual([8]);
  });
  it('with more builds open than one run reads, the newest is found all the same', async () => {
    for (let i = 1; i <= 3000; i++) build(`b${i}`, addr(i), 20 - i / 200);
    const log = logger({ [tx(1)]: ['b3000'] });
    const run = (random: number) => indexSiteSwaps(NOW, { read: chain(paid(tx(1), addr(3000), 100)), log, clock, random: () => random });
    expect(await run(0)).toMatchObject({ open: 2500, counted: 0 });
    expect(await run(0.5)).toMatchObject({ open: 2500, counted: 1 });
  });
  it('a node that is down marks nobody as busy', async () => {
    for (let i = 1; i <= 8; i++) build(`b${i}`, addr(i), 5);
    await indexSiteSwaps(NOW, { read: () => Promise.reject(new Error('rpc down')), log: logger({}), clock });
    const read = chain();
    await indexSiteSwaps(NOW, { read, log: logger({}), clock });
    expect(read.mock.calls.map(([q]) => q.accounts.length)).toEqual([8]);
  });
  it('a build no longer remembered is dropped; Redis down is a quiet empty run', async () => {
    fx.z.set('gone', NOW - 130 * 60_000);
    await indexSiteSwaps(NOW, { read: chain(), log: logger({}), clock });
    expect(fx.z.size).toBe(0);
    fx.down = true;
    expect(await indexSiteSwaps(NOW, { read: chain(), log: logger({}), clock })).toMatchObject({ open: 0, counted: 0, failed: 1 });
  });
});
