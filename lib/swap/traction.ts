// The public traction page's numbers (/traction, 2026-11-21): swaps signed through Afterbook and found
// onchain with its Builder Code (the swap log, lib/swap/swapLog.ts), test wallets left out
// (lib/swap/testWallets.ts), and paid x402 calls (lib/server/x402Ledger.ts). Read through Next's data cache for an
// hour, so views don't each cost Redis requests (two for the swaps, one for the paid calls).
import 'server-only';
import { unstable_cache } from 'next/cache';
import { swapRecords, summarizeSwaps, type SwapRecord, type SwapStats } from './swapLog';
import { testWalletIds } from './testWallets';
import { last30Days, paidCalls, summarizePaidCalls, type PaidCallStats } from '../server/x402Ledger';

const DAY = 86_400_000;

export interface Traction {
  month: SwapStats;
  /** Since the log began (records are kept 400 days). */
  all: SwapStats;
  /** When the oldest counted swap was signed; null with none. */
  sinceMs: number | null;
  /** x402 calls paid and settled onchain (lib/server/x402Ledger.ts); null when the ledger couldn't be read. */
  paid: { month: PaidCallStats; all: PaidCallStats } | null;
  /** The latest swaps signed by an agent's own wallet (source x402), newest first, with their transaction (owner,
   *  2026-12-17: agents' swaps only, so anyone can check them on Basescan; people's swaps stay counts only). */
  agentSwaps: AgentSwapRow[];
  at: number;
}

export interface AgentSwapRow {
  at: number;
  symbol: string;
  side: 'buy' | 'sell';
  usd: number;
  /** The transaction hash (a smart account's record id "<hash>:<n>" is cut to the hash). */
  tx: string;
}

/** How many agent swaps /traction lists. */
export const AGENT_SWAPS_SHOWN = 10;

export function latestAgentSwaps(records: SwapRecord[], testIds: Set<string>, n = AGENT_SWAPS_SHOWN): AgentSwapRow[] {
  return records
    .filter((r) => r.source === 'x402' && !testIds.has(r.wallet) && /^0x[0-9a-fA-F]{64}(:\d+)?$/.test(r.hash))
    .sort((a, b) => b.at - a.at)
    .slice(0, n)
    .map((r) => ({ at: r.at, symbol: r.symbol, side: r.side, usd: r.usd, tx: r.hash.split(':')[0] }));
}

export async function computeTraction(now = Date.now()): Promise<Traction | null> {
  const [records, calls] = await Promise.all([swapRecords(400), paidCalls().catch(() => null)]);
  if (!records) return null;
  const ids = testWalletIds();
  const all = summarizeSwaps(records, 400, ids);
  const counted = records.filter((r) => !ids.has(r.wallet));
  return {
    month: summarizeSwaps(
      records.filter((r) => r.at >= now - 30 * DAY),
      30,
      ids,
    ),
    all,
    sinceMs: counted.length ? Math.min(...counted.map((r) => r.at)) : null,
    paid: calls ? { month: summarizePaidCalls(calls, last30Days(now)), all: summarizePaidCalls(calls) } : null,
    agentSwaps: latestAgentSwaps(records, ids),
    at: now,
  };
}

// v3 (2026-11-25): `paid` added; a new key so a cached v2 result (without it) is never read. v5 (2026-12-17): `agentSwaps`.
export const getTraction = unstable_cache(() => computeTraction(), ['traction-v5'], { revalidate: 3600 });
