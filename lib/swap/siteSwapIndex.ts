// People's swaps counted from the chain (2026-12-29): the browser reports a finished swap (/api/swap/log), but a phone can
// drop or reload the page while its person is in the wallet, and then nobody does. (A real NVDAc sale at 15:42 UTC that day:
// built 35 seconds earlier, the page loaded afresh as it was mined, no report, no sale in History.) So every swap built for the site
// is noted (rememberBuiltSwap: its build's hash in one sorted set), and the 5-minute alerts cron asks the chain which of
// those wallets received the token their swap pays out, then hands each such transaction to logSwap, the same check a
// reported hash gets. Nothing is counted that logSwap wouldn't count, and a swap already reported is a duplicate there.
// Agents' trades keep their own index (agentSwapIndex.ts). Bookkeeping only: never part of building or sending a trade.
//
// Most builds are never signed, so no build gets a query of its own: one log query covers up to ACCOUNTS_PER_QUERY wallets
// and TOKENS_PER_QUERY tokens (our node's limit). Cost: a ZADD per build and a ZREM per logged swap; per cron run one ZRANGE, and only
// with builds open, one MGET, at most one ZREM and one SET, two block reads and usually one or two log queries (at most MAX_QUERIES).
import { encodeEventTopics, erc20Abi, getAddress, numberToHex, pad, type Hex } from 'viem';
import { redis } from '../server/redis';
import { getClient } from '../market/quote';
import { readChainClock, type ChainClock } from './agentSwapIndex';
import { BUILDS_PENDING, BUILT_KEY, BUILT_TTL_S, logSwap, type BuiltSwap } from './swapLog';

/** KyberSwap's calldata expires about 20 minutes after it is built (an ETH buy's after 5): nothing is mined later. */
export const LOOK_FOR_MS = 25 * 60_000;
/** A build this fresh waits for the next run: the browser's own report comes first, and our node has the block. */
const SETTLE_MS = 60_000;
/** The block estimate can drift a little. */
const MARGIN_MS = 30_000;
/** Builds looked at in one run; with more open, a different part of them each time, so none waits behind the rest. */
const MAX_BUILDS = 2_500;
const MAX_IDS = 20_000;
const ACCOUNTS_PER_QUERY = 500;
const TOKENS_PER_QUERY = 10;
const BLOCKS_PER_QUERY = BigInt(9_000);
const MAX_QUERIES = 20;
/** Transactions checked for one wallet in a run. Anyone can ask for a build in a busy contract's name: its many transfers must not
 *  use up the time for other people's swaps, so wallets take turns too, and what was checked once isn't checked again. */
const MAX_TXS_PER_WALLET = 10;
/** What earlier runs learned, for as long as a build is remembered: transactions logSwap has answered for, and wallets with
 *  too many transfers to read, asked about last and alone. Written only when it changes. */
const LEARNED = 'swapbuild:learned';
const MAX_LEARNED = 500;
interface Learned {
  checked: string[];
  busy: string[];
}
const RUN_BUDGET_MS = 20_000;

interface OpenBuild {
  id: string;
  account: `0x${string}`;
  out: `0x${string}`;
  min: bigint;
  builtAtMs: number;
}

/** What one wallet received of one token in one transaction. */
export interface Received {
  hash: Hex;
  token: string;
  account: string;
  value: bigint;
  blockNumber: bigint;
}

export interface ReceivedQuery {
  tokens: `0x${string}`[];
  accounts: `0x${string}`[];
  fromBlock: bigint;
  toBlock: bigint;
}

const [TRANSFER] = encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer' });

async function readReceived(q: ReceivedQuery): Promise<Received[]> {
  const logs = (await getClient().request({
    method: 'eth_getLogs',
    params: [{ address: q.tokens, topics: [TRANSFER, null, q.accounts.map((a) => pad(a, { size: 32 }))], fromBlock: numberToHex(q.fromBlock), toBlock: numberToHex(q.toBlock) }],
  })) as { address: string; topics: Hex[]; data: Hex; transactionHash: Hex; blockNumber: Hex }[];
  return logs.map((l) => ({ hash: l.transactionHash, token: l.address.toLowerCase(), account: `0x${l.topics[2].slice(26)}`.toLowerCase(), value: BigInt(l.data), blockNumber: BigInt(l.blockNumber) }));
}

const chunks = <T,>(all: T[], size: number): T[][] => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));

const isOpen = (b: Partial<BuiltSwap> | null): b is BuiltSwap & { out: string; minRaw: string; builtAtMs: number } =>
  !!b && typeof b.account === 'string' && typeof b.out === 'string' && typeof b.minRaw === 'string' && /^\d+$/.test(b.minRaw) && typeof b.builtAtMs === 'number';

export interface SiteIndexResult {
  open: number;
  queries: number;
  counted: number;
  failed: number;
}

/** The cron's step. A build leaves the set when logSwap counts it (there), or once the chain was read past its expiry and
 *  nothing was found. A failed read leaves it for the next run, until logSwap no longer remembers it. Never throws. */
export async function indexSiteSwaps(
  now = Date.now(),
  deps: { read?: typeof readReceived; log?: typeof logSwap; clock?: () => Promise<ChainClock>; elapsed?: () => number; random?: () => number } = {},
): Promise<SiteIndexResult> {
  const read = deps.read ?? readReceived;
  const log = deps.log ?? logSwap;
  const started = Date.now();
  const elapsed = deps.elapsed ?? (() => Date.now() - started);
  const out: SiteIndexResult = { open: 0, queries: 0, counted: 0, failed: 0 };
  if (!redis) return out;
  try {
    const all = await redis.zrange<string[]>(BUILDS_PENDING, 0, now - SETTLE_MS, { byScore: true, offset: 0, count: MAX_IDS });
    if (!all.length) return out;
    const at = all.length > MAX_BUILDS ? Math.floor((deps.random ?? Math.random)() * all.length) : 0;
    const ids = [...all.slice(at), ...all.slice(0, at)].slice(0, MAX_BUILDS);
    const [learned, ...found] = await redis.mget<[Learned | null, ...(BuiltSwap | null)[]]>(LEARNED, ...ids.map(BUILT_KEY));
    const checked = new Set(learned?.checked ?? []);
    const busy = new Set(learned?.busy ?? []);
    let changed = false;
    /** Wallets that failed on their own this run. */
    const failedAlone = new Set<string>();
    let answered = 0;
    const over = new Set<string>();
    const open: OpenBuild[] = [];
    ids.forEach((id, i) => {
      const b = found[i];
      if (isOpen(b) && now - b.builtAtMs < BUILT_TTL_S * 1000) open.push({ id, account: getAddress(b.account), out: getAddress(b.out), min: BigInt(b.minRaw), builtAtMs: b.builtAtMs });
      else over.add(id); // no longer remembered: logSwap couldn't count it
    });
    out.open = open.length;
    /** Builds whose window wasn't read whole, or whose transaction couldn't be checked: looked at again next run. */
    const again = new Set<string>();
    if (open.length) {
      const clock = await (deps.clock ?? (() => readChainClock()))();
      const blockAt = (ms: number) => clock.headNumber - BigInt(Math.max(0, Math.round((clock.headMs - ms) / clock.msPerBlock)));
      const got: Received[] = [];

      const ask = async (group: OpenBuild[], range: { fromBlock: bigint; toBlock: bigint }): Promise<void> => {
        if (out.queries >= MAX_QUERIES || elapsed() > RUN_BUDGET_MS) return group.forEach((b) => again.add(b.id));
        out.queries++;
        try {
          got.push(...(await read({ tokens: [...new Set(group.map((b) => b.out))], accounts: [...new Set(group.map((b) => b.account))], ...range })));
          answered++;
        } catch (err) {
          // One wallet that receives thousands of transfers must not hide everyone else's trades: ask for each half on its own.
          if (new Set(group.map((b) => b.account)).size > 1) {
            const half = Math.ceil(group.length / 2);
            await ask(group.slice(0, half), range);
            await ask(group.slice(half), range);
            return;
          }
          group.forEach((b) => again.add(b.id));
          failedAlone.add(group[0].account);
          console.error('[siteSwapIndex] log query', err instanceof Error ? err.message.slice(0, 200) : err);
        }
      };
      const late = (b: OpenBuild) => b.builtAtMs + LOOK_FOR_MS < clock.headMs;
      const known = new Set(busy);
      // The late ones (kept after a failed read) on their own, so they don't widen everyone's range; the busy wallets last, one by one.
      const calm = open.filter((b) => !known.has(b.account));
      const rounds = [calm.filter((b) => !late(b)), calm.filter(late), ...[...known].map((a) => open.filter((b) => b.account === a))];
      for (const round of rounds) for (const some of chunks([...new Set(round.map((b) => b.out))].sort(), TOKENS_PER_QUERY)) {
        // Sorted by wallet, so a basket's legs stay in one query.
        const theirs = round.filter((b) => some.includes(b.out)).sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : 0));
        for (const group of chunks(theirs, ACCOUNTS_PER_QUERY)) {
          const last = clock.headNumber;
          for (let from = blockAt(Math.min(...group.map((b) => b.builtAtMs)) - MARGIN_MS); from <= last; from += BLOCKS_PER_QUERY) {
            const to = from + BLOCKS_PER_QUERY - BigInt(1);
            await ask(group, { fromBlock: from, toBlock: to < last ? to : last });
          }
        }
      }

      // Only when the node answered for others: a node that is down says nothing about a wallet. One that was read is busy no more.
      if (answered) {
        for (const { account } of open) {
          if (failedAlone.has(account) ? !busy.has(account) : busy.has(account) && !open.some((b) => b.account === account && again.has(b.id))) changed = true;
          else continue;
          if (failedAlone.has(account)) busy.add(account);
          else busy.delete(account);
        }
      }

      // Added up per transaction: a split route can pay the wallet in several transfers.
      const sums = new Map<string, Received>();
      for (const r of got) {
        const key = `${r.hash}:${r.token}:${r.account}`;
        const before = sums.get(key);
        sums.set(key, before ? { ...before, value: before.value + r.value } : { ...r });
      }
      const wanted = new Map<Hex, string[]>();
      const byWallet = new Map<string, Set<Hex>>();
      for (const b of open) {
        const since = blockAt(b.builtAtMs - MARGIN_MS);
        const txs = [...sums.values()].filter((r) => r.token === b.out.toLowerCase() && r.account === b.account.toLowerCase() && r.value >= b.min && r.blockNumber >= since && !checked.has(r.hash));
        const mine = byWallet.get(b.account) ?? new Set<Hex>();
        byWallet.set(b.account, mine);
        for (const { hash } of txs.sort((x, y) => Number(x.blockNumber - y.blockNumber))) {
          if (!mine.has(hash) && mine.size >= MAX_TXS_PER_WALLET) {
            again.add(b.id);
            break;
          }
          mine.add(hash);
          wanted.set(hash, [...(wanted.get(hash) ?? []), b.id]);
        }
      }
      // Each wallet's first, then each one's second, and so on.
      const queues = [...byWallet.values()].map((s) => [...s]);
      const inTurn = new Set(Array.from({ length: MAX_TXS_PER_WALLET }, (_, n) => queues.flatMap((q) => q.slice(n, n + 1))).flat());
      for (const hash of inTurn) {
        const builds = wanted.get(hash)!;
        try {
          if (elapsed() > RUN_BUDGET_MS) throw new Error('out of time');
          const r = await log(hash);
          if (r.ok && !r.duplicate) out.counted += r.records.length;
          // Also one that was logged already: it must not take a wallet's turn again.
          if (r.ok || r.reason !== 'store unavailable') {
            checked.add(hash);
            changed = true;
          }
        } catch (err) {
          builds.forEach((id) => again.add(id));
          out.failed++;
          console.error('[siteSwapIndex] logSwap', err instanceof Error ? err.message.slice(0, 200) : err);
        }
      }
      for (const b of open) if (late(b) && !again.has(b.id)) over.add(b.id);
      if (changed) await redis.set(LEARNED, { checked: [...checked].slice(-MAX_LEARNED), busy: [...busy].slice(-MAX_LEARNED) } satisfies Learned, { ex: BUILT_TTL_S });
      out.failed += again.size ? 1 : 0;
    }
    if (over.size) await redis.zrem(BUILDS_PENDING, ...over);
  } catch (err) {
    out.failed++;
    console.error('[siteSwapIndex]', err instanceof Error ? err.message.slice(0, 200) : err);
  }
  return out;
}
