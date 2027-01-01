'use client';

import { useEffect, useState } from 'react';
import { useConfig, useReadContracts } from 'wagmi';
import { readContracts } from 'wagmi/actions';
import { base } from 'wagmi/chains';
import { multicall3Abi, zeroAddress, type ContractFunctionParameters } from 'viem';
import { AAVE_MAG7_SPOKE, AAVE_ORACLE_ABI, SPOKE_ABI, type AaveReserve } from '@/lib/lending/aaveBorrow';
import { BASE_PRICE_MAX_AGE_MS, basePricesOf, feedStatuses, type BasePrices, type FeedStatus } from '@/lib/lending/shutMarket';
import { FEED_ABI, FEED_REGISTRY, REGISTRY_ABI } from '@/lib/market/chainlinkFeeds';
import { getSessionInfo } from '@/lib/market/marketClock';

// What the borrow panel reads besides the loan itself: Base's prices while the US market is shut, and the state of the
// Chainlink feeds Aave prices the stocks with. Both are apart from the loan's own read, so that neither failing can take
// the form away: repaying and adding collateral must always work. The rules are in lib/lending/shutMarket.ts.

/** `offsetMs`: how far Base's clock is ahead of the device's (useFeeds). */
const shutNow = (offsetMs: number) => getSessionInfo(new Date(Date.now() + offsetMs)).state.startsWith('closed');

const readTape = async (): Promise<BasePrices | null> => {
  try {
    const res = await fetch('/api/tape', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    return basePricesOf(res.ok, await res.json());
  } catch {
    return null;
  }
};

/** Base's price per token (the pool's per-share mid times the multiplier) from the tape, read every 30 s and only while the
 *  market is shut. On screen the last good one is kept with its time: healthAtBase decides when it is too old. `readNow` is for
 *  just before signing: a new answer (asked twice at most) or null, never the kept one, and the screen then shows the same. */
export function useBasePrices(enabled: boolean, offsetMs: number): { base: BasePrices | null; readNow: () => Promise<BasePrices | null> } {
  const [base, setBase] = useState<BasePrices | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const got = shutNow(offsetMs) ? await readTape() : null;
      if (!live) return;
      // Two answers can come from different servers: keep the newer.
      if (got) setBase((last) => (last && last.fetchedAt > got.fetchedAt ? last : got));
      redraw((n) => n + 1); // also when nothing came: the last one gets older, and the market opens
      timer = setTimeout(tick, BASE_PRICE_MAX_AGE_MS / 3);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, offsetMs]);
  const readNow = async () => {
    if (!shutNow(offsetMs)) return null; // nothing is asked of Base's price while the real stocks trade
    const got = (await readTape()) ?? (await readTape());
    setBase(got);
    return got;
  };
  return { base, readNow };
}

/** Per stock reserve, whether its feed is paused (Coinbase's registry) or Aave paused the stock itself, and when the feed last
 *  changed; `asked` once the first read has ended, well or not; `offsetMs`
 *  corrects the device's clock to Base's. A stock whose reads failed, or that Aave now prices with another feed than the page was given, is missing from the map. */
export function useFeeds(listed: AaveReserve[], oracle: `0x${string}`, enabled: boolean): { feeds: Map<number, FeedStatus>; asked: boolean; offsetMs: number; readNow: (waitMs?: number) => Promise<{ feeds: Map<number, FeedStatus>; now: number | null }> } {
  const config = useConfig();
  // Which feed Aave uses, asked here too: one the server couldn't read, or that Aave has changed since, is put right without a reload.
  const sources = useReadContracts({
    contracts: listed.map((s) => ({ address: oracle, abi: AAVE_ORACLE_ABI, functionName: 'getReserveSource', args: [BigInt(s.reserveId)], chainId: base.id }) as const),
    query: { enabled, refetchInterval: 60_000 },
  });
  const stocks = listed.map((s, i) => ({ ...s, feed: (sources.data?.[i]?.result as `0x${string}` | undefined) ?? s.feed }));
  const contracts = [...stocks.flatMap((s) => [
    { address: FEED_REGISTRY, abi: REGISTRY_ABI, functionName: 'getOracleParams', args: [s.token], chainId: base.id },
    { address: AAVE_MAG7_SPOKE, abi: SPOKE_ABI, functionName: 'getReserveConfig', args: [BigInt(s.reserveId)], chainId: base.id },
    { address: oracle, abi: AAVE_ORACLE_ABI, functionName: 'getReserveSource', args: [BigInt(s.reserveId)], chainId: base.id },
    { address: s.feed ?? zeroAddress, abi: FEED_ABI, functionName: 'latestRoundData', chainId: base.id },
  ]), { address: base.contracts.multicall3.address, abi: multicall3Abi, functionName: 'getCurrentBlockTimestamp', chainId: base.id }] as unknown as readonly ContractFunctionParameters[];
  const decode = (read: Parameters<typeof feedStatuses>[1]) => feedStatuses(stocks, read);
  /** Base's own time in ms, the last of the reads. */
  const timeOf = (read: Parameters<typeof feedStatuses>[1]) => {
    const last = read?.[contracts.length - 1];
    return last?.status === 'success' ? Number(last.result as bigint) * 1000 : null;
  };
  const { data, dataUpdatedAt, isFetched } = useReadContracts({ contracts, query: { enabled, refetchInterval: (q) => ((q.state.data as { status: string }[] | undefined)?.every((d) => d.status === 'success') ? 60_000 : 15_000) } });
  const readNow = async (waitMs = 15_000) => {
    const late = new Promise<undefined>((r) => setTimeout(() => r(undefined), waitMs));
    const read = await Promise.race([readContracts(config, { contracts }).catch(() => undefined), late]);
    return { feeds: decode(read), now: timeOf(read) };
  };
  // The device's clock decides nothing by itself: one set wrong would hide the warning or call a good feed stuck. Seconds are only
  // the age of the block, so they aren't followed.
  const chainNow = timeOf(data);
  const ahead = chainNow == null ? 0 : chainNow - dataUpdatedAt;
  return { feeds: decode(data), asked: isFetched, offsetMs: Math.abs(ahead) > 30_000 ? Math.round(ahead / 10_000) * 10_000 : 0, readNow };
}
