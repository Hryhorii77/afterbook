// Agent swaps counted from the chain (2026-12-17): an agent that pays for a trade (/api/v1/x402/trade) and sends it is
// asked to POST the hash to /api/swap/log, and most won't. So every paid build is also noted here (one sorted-set entry:
// the wallet, the token it spends, the swap's 2-minute window), and the 5-minute alerts cron looks on the chain, once
// that window has closed, for transfers of that token out of that wallet inside it, and hands each transaction to
// logSwap, the same check a reported hash gets (the mined call must be exactly one Afterbook built, from that wallet,
// with the router's own Swapped event). Nothing is counted that logSwap wouldn't count; a swap already reported is a
// duplicate there. Bookkeeping only: never part of building, checking or sending a trade.
// Cost: one Redis ZADD per paid build; per cron run one ZRANGE (and a ZREM per entry handled), plus two block reads per run
// (the block time), and per entry due one ZREM and one log query over the window (about 900 blocks at Base's 200 ms).
import { getAddress, parseAbiItem, type Hex } from 'viem';
import { redis } from '../server/redis';
import { getClient } from '../market/quote';
import { logSwap } from './swapLog';

const KEY = 'agenttrade:pending';
/** Entries handled per cron run (a paid build is rare; this only bounds a backlog). */
const MAX_PER_RUN = 20;
/** Transactions handed to logSwap per entry: a real trade is the swap plus, on a buy, the x402 fee's transfer. A wallet
 *  that moves the token many times in the window gets only its first few looked at (review of 2026-12-17: a few hundred
 *  transfers must not stretch a run past the cron's 60 s). */
const MAX_TXS_PER_ENTRY = 5;
/** Stop starting new entries after this long, so the alerts beside it keep their time. */
const RUN_BUDGET_MS = 20_000;
/** Give up on an entry this long after its deadline (logSwap needs the build, which is remembered 2 hours). */
const GIVE_UP_MS = 90 * 60_000;
/** Look this much before the build and after the deadline, in time (the block estimate below can drift a little). */
const MARGIN_MS = 30_000;
/** Blocks back from the head to measure the chain's block time (Base: 2 s until 2026, 200 ms when checked 2026-12-17). */
const MEASURE_BLOCKS = BigInt(10_000);
const TRANSFER = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

export interface PendingAgentSwap {
  /** The paying wallet the trade was built for. */
  account: `0x${string}`;
  /** The token the swap spends out of it (USDC on a buy, the stock token on a sell). */
  tokenIn: `0x${string}`;
  builtAtMs: number;
  /** The swap's onchain deadline, epoch ms: it can only be mined before this. */
  deadlineMs: number;
}

/** The stored member, fields in one fixed order: the same string whether written here or rebuilt from a member Upstash
 *  returned already parsed, so the ZREM always matches. */
function memberOf(p: PendingAgentSwap): string {
  return JSON.stringify({ account: p.account.toLowerCase(), tokenIn: p.tokenIn.toLowerCase(), builtAtMs: p.builtAtMs, deadlineMs: p.deadlineMs });
}

/** Called by the paid trade route after a build. Bookkeeping: never throws. */
export async function notePendingAgentSwap(p: PendingAgentSwap): Promise<void> {
  if (!redis) return;
  try {
    await redis.zadd(KEY, { score: p.deadlineMs, member: memberOf(p) });
  } catch (err) {
    console.error('[agentSwapIndex] note', err instanceof Error ? err.message : err);
  }
}

export interface ChainClock {
  headNumber: bigint;
  headMs: number;
  msPerBlock: number;
}

/** The head and the block time measured over the last MEASURE_BLOCKS: read once per run. */
export async function readChainClock(client = getClient()): Promise<ChainClock> {
  const head = await client.getBlock();
  const back = await client.getBlock({ blockNumber: head.number - MEASURE_BLOCKS });
  const msPerBlock = ((Number(head.timestamp) - Number(back.timestamp)) * 1000) / Number(MEASURE_BLOCKS);
  if (!(msPerBlock > 0)) throw new Error('could not measure the block time');
  return { headNumber: head.number, headMs: Number(head.timestamp) * 1000, msPerBlock };
}

/** Transactions in which `tokenIn` left `account` between the build and the deadline (block numbers estimated from the
 *  clock, widened by MARGIN_MS each side), at most MAX_TXS_PER_ENTRY, in chain order. The x402 fee's own transfer shows
 *  up on a buy too; logSwap refuses it without writing anything. */
export async function findCandidateTxs(p: PendingAgentSwap, clock: ChainClock, client = getClient()): Promise<Hex[]> {
  const blockAt = (ms: number) => clock.headNumber - BigInt(Math.max(0, Math.round((clock.headMs - ms) / clock.msPerBlock)));
  const fromBlock = blockAt(p.builtAtMs - MARGIN_MS);
  const toBlock = [blockAt(p.deadlineMs + MARGIN_MS), clock.headNumber].reduce((a, b) => (a < b ? a : b));
  if (toBlock < fromBlock) return [];
  const logs = await client.getLogs({ address: getAddress(p.tokenIn), event: TRANSFER, args: { from: getAddress(p.account) }, fromBlock, toBlock });
  const all = [...new Set(logs.map((l) => l.transactionHash))];
  if (all.length > MAX_TXS_PER_ENTRY) console.warn('[agentSwapIndex] busy window', all.length, 'transfers; looking at', MAX_TXS_PER_ENTRY);
  return all.slice(0, MAX_TXS_PER_ENTRY);
}

export interface IndexRunResult {
  checked: number;
  counted: number;
  failed: number;
}

/** The cron's step. Each due entry is removed before it is looked up, so a run cut short can never leave one that blocks
 *  later runs; a caught read error puts it back until GIVE_UP_MS. Entries past that are dropped in one command per run.
 *  Never throws. */
export async function indexAgentSwaps(
  now = Date.now(),
  deps: { find?: typeof findCandidateTxs; log?: typeof logSwap; clock?: () => Promise<ChainClock>; elapsed?: () => number } = {},
): Promise<IndexRunResult> {
  const find = deps.find ?? findCandidateTxs;
  const log = deps.log ?? logSwap;
  const started = Date.now();
  const elapsed = deps.elapsed ?? (() => Date.now() - started);
  const out: IndexRunResult = { checked: 0, counted: 0, failed: 0 };
  if (!redis) return out;
  await redis.zremrangebyscore(KEY, 0, now - GIVE_UP_MS).catch(() => {});
  // Due: the deadline passed at least a minute ago, so the swap (if any) is mined and our node has it.
  const due = await redis.zrange<string[]>(KEY, 0, now - 60_000, { byScore: true, offset: 0, count: MAX_PER_RUN }).catch(() => null);
  if (!due?.length) return out;
  let clock: ChainClock | null = null;
  for (const member of due) {
    if (elapsed() > RUN_BUDGET_MS) break;
    const raw = typeof member === 'string' ? member : memberOf(member as PendingAgentSwap);
    let p: PendingAgentSwap | null = null;
    try {
      p = JSON.parse(raw) as PendingAgentSwap;
    } catch {
      p = null;
    }
    // Removed first: whatever happens next, this entry can't come back on its own.
    if ((await redis.zrem(KEY, raw).catch(() => null)) !== 1) continue; // gone already, or Redis failed: leave it
    if (!p || !/^0x[0-9a-f]{40}$/.test(p.account) || !/^0x[0-9a-f]{40}$/.test(p.tokenIn) || !(p.deadlineMs > 0)) continue;
    out.checked++;
    try {
      clock ??= await (deps.clock ?? (() => readChainClock()))();
      for (const hash of await find(p, clock)) {
        if (elapsed() > RUN_BUDGET_MS + 10_000) break; // a stalling node: leave the rest (the agent can still report it)
        const r = await log(hash).catch(() => null);
        if (r?.ok && !r.duplicate) out.counted += r.records.length;
      }
    } catch (err) {
      out.failed++;
      console.error('[agentSwapIndex] lookup', err instanceof Error ? err.message : err);
      if (now - p.deadlineMs < GIVE_UP_MS) await redis.zadd(KEY, { score: p.deadlineMs, member: raw }).catch(() => {});
    }
  }
  return out;
}
