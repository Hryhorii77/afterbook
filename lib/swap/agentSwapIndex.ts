// Agent swaps counted from the chain (2026-12-17): an agent that pays for a trade (/api/v1/x402/trade) and sends it is
// asked to POST the hash to /api/swap/log, and most won't. So every paid build is also noted here (one sorted-set entry:
// the wallet, the token it spends, the swap's 2-minute window), and the 5-minute alerts cron looks on the chain, once
// that window has closed, for transfers of that token out of that wallet inside it, and hands each transaction to
// logSwap, the same check a reported hash gets (the mined call must be exactly one Afterbook built, from that wallet,
// with the router's own Swapped event). Nothing is counted that logSwap wouldn't count; a swap already reported is a
// duplicate there. Bookkeeping only: never part of building, checking or sending a trade.
// Cost: one Redis ZADD per paid build; per cron run one ZREMRANGEBYSCORE and one ZRANGE, plus two block reads (the block
// time) when an entry is due; per entry due one ZREM (and a ZADD when it is put back) and one log query over the window
// (two minutes plus MARGIN_MS each side: about 900 blocks at Base's 200 ms, measured 2026-12-25).
import { getAddress, parseAbiItem, type Hex } from 'viem';
import { redis } from '../server/redis';
import { getClient } from '../market/quote';
import { logSwap } from './swapLog';
import { AGENT_PENDING_MAX_MIN } from '../legal/retention';

const KEY = 'agenttrade:pending';
/** Entries handled per cron run (a paid build is rare; this only bounds a backlog). */
const MAX_PER_RUN = 20;
/** Transactions handed to logSwap per entry, counted after x402 fee payments are left out (a real trade is one swap). A
 *  wallet that moves the token many times in the window gets only its first few looked at (review of 2026-12-17: a few
 *  hundred transfers must not stretch a run past the cron's 60 s). */
const MAX_TXS_PER_ENTRY = 5;
/** Stop starting new entries after this long, so the alerts beside it keep their time. */
const RUN_BUDGET_MS = 20_000;
/** Give up on an entry this long after its deadline (logSwap needs the build, which is remembered 2 hours; /terms states
 *  it from the same constant). */
const GIVE_UP_MS = AGENT_PENDING_MAX_MIN * 60_000;
/** Where x402 fees are paid: a buy's fee is a USDC transfer out of the same wallet in the same window, never the swap, so
 *  it is left out before the MAX_TXS_PER_ENTRY cap (review of #304: several buys within 30 s would otherwise crowd out a
 *  swap). Read from the env directly: lib/server/x402.ts pulls in the whole x402 server. */
const PAYOUT = /^0x[0-9a-fA-F]{40}$/.test(process.env.X402_PAYOUT_ADDRESS?.trim() ?? '') ? process.env.X402_PAYOUT_ADDRESS!.trim().toLowerCase() : null;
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
  return JSON.stringify({ account: String(p.account).toLowerCase(), tokenIn: String(p.tokenIn).toLowerCase(), builtAtMs: p.builtAtMs, deadlineMs: p.deadlineMs });
}

/** A member read back from Redis (a string, or an object Upstash already parsed) as its stored string, or null when it
 *  can't be one. Never throws. */
function rawMember(member: unknown): string | null {
  if (typeof member === 'string') return member;
  if (!member || typeof member !== 'object') return null;
  try {
    // A valid entry in the fixed field order; anything else exactly as it came (parsing and re-serialising a JSON string
    // gives the same string back), so its ZREM still matches and it is dropped.
    return isPending(member) ? memberOf(member) : JSON.stringify(member);
  } catch {
    return null;
  }
}

function isPending(p: unknown): p is PendingAgentSwap {
  const q = p as Partial<PendingAgentSwap> | null;
  return (
    !!q &&
    typeof q.account === 'string' &&
    /^0x[0-9a-f]{40}$/.test(q.account) &&
    typeof q.tokenIn === 'string' &&
    /^0x[0-9a-f]{40}$/.test(q.tokenIn) &&
    typeof q.builtAtMs === 'number' &&
    typeof q.deadlineMs === 'number' &&
    q.builtAtMs > 0 &&
    q.builtAtMs <= q.deadlineMs
  );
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
 *  clock, widened by MARGIN_MS each side), in chain order, leaving out transfers to the x402 payout address (a buy's
 *  fee), then at most MAX_TXS_PER_ENTRY. Anything else that isn't our swap, logSwap refuses without writing anything. */
export async function findCandidateTxs(p: PendingAgentSwap, clock: ChainClock, client = getClient()): Promise<Hex[]> {
  const blockAt = (ms: number) => clock.headNumber - BigInt(Math.max(0, Math.round((clock.headMs - ms) / clock.msPerBlock)));
  const fromBlock = blockAt(p.builtAtMs - MARGIN_MS);
  const toBlock = [blockAt(p.deadlineMs + MARGIN_MS), clock.headNumber].reduce((a, b) => (a < b ? a : b));
  if (toBlock < fromBlock) return [];
  const logs = await client.getLogs({ address: getAddress(p.tokenIn), event: TRANSFER, args: { from: getAddress(p.account) }, fromBlock, toBlock });
  const all = [...new Set(logs.filter((l) => !PAYOUT || l.args.to?.toLowerCase() !== PAYOUT).map((l) => l.transactionHash))];
  if (all.length > MAX_TXS_PER_ENTRY) console.warn('[agentSwapIndex] busy window', all.length, 'transfers; looking at', MAX_TXS_PER_ENTRY);
  return all.slice(0, MAX_TXS_PER_ENTRY);
}

export interface IndexRunResult {
  checked: number;
  counted: number;
  failed: number;
}

/** The cron's step. Each due entry is removed before it is looked up, so a run cut short can never leave one that blocks
 *  later runs. It is put back, until GIVE_UP_MS, when the chain read fails, logSwap throws, or the run runs out of time
 *  part way (see below). Entries past GIVE_UP_MS are dropped in one command per run.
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
    // A member that can't be read is removed as it is (the cleanup above drops it anyway once it is old).
    const raw = rawMember(member);
    if (raw == null) {
      await redis.zrem(KEY, member as string).catch(() => {});
      continue;
    }
    let p: unknown = null;
    try {
      p = JSON.parse(raw);
    } catch {
      p = null;
    }
    // Removed first: whatever happens next, this entry can't come back on its own.
    if ((await redis.zrem(KEY, raw).catch(() => null)) !== 1) continue; // gone already, or Redis failed: leave it
    if (!isPending(p)) continue;
    out.checked++;
    // Put back for the next run (logSwap is idempotent, so hashes already looked at are safe to look at again) when the
    // chain read failed, logSwap threw (a node or Redis error; a transaction that isn't our swap is an answer, not a
    // throw), or the run ran out of time part way.
    let retry = false;
    try {
      clock ??= await (deps.clock ?? (() => readChainClock()))();
      for (const hash of await find(p, clock)) {
        if (elapsed() > RUN_BUDGET_MS + 10_000) {
          retry = true;
          break;
        }
        const r = await log(hash).catch((err) => {
          retry = true;
          console.error('[agentSwapIndex] logSwap', err instanceof Error ? err.message : err);
          return null;
        });
        if (r?.ok && !r.duplicate) out.counted += r.records.length;
      }
    } catch (err) {
      retry = true;
      console.error('[agentSwapIndex] lookup', err instanceof Error ? err.message : err);
    }
    if (retry) {
      out.failed++;
      if (now - p.deadlineMs < GIVE_UP_MS) await redis.zadd(KEY, { score: p.deadlineMs, member: raw }).catch(() => {});
    }
  }
  return out;
}
