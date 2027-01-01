'use client';

import { useEffect, useRef, useState } from 'react';
import { useConfig, useReadContracts } from 'wagmi';
import { readContracts } from 'wagmi/actions';
import { base } from 'wagmi/chains';
import { zeroAddress, type ContractFunctionParameters } from 'viem';
import { AAVE_MAG7_SPOKE, AAVE_ORACLE_ABI, SPOKE_ABI, type AaveReserve } from '@/lib/lending/aaveBorrow';
import { BASE_PRICE_MAX_AGE_MS, type BasePrices, type FeedStatus } from '@/lib/lending/shutMarket';
import { CHAINLINK_FEEDS, FEED_ABI, FEED_REGISTRY, REGISTRY_ABI } from '@/lib/market/chainlinkFeeds';
import { getSessionInfo } from '@/lib/market/marketClock';

// What the borrow panel reads besides the loan itself: Base's prices while the US market is shut, and the state of the
// Chainlink feeds Aave prices the stocks with. Both are apart from the loan's own read, so that neither failing can take
// the form away: repaying and adding collateral must always work. The rules are in lib/lending/shutMarket.ts.

const shutNow = () => getSessionInfo().state.startsWith('closed');

/** Base's price per token (the pool's per-share mid times the multiplier) from the tape, read every 30 s and only while the
 *  market is shut. The last good one is kept with its time: healthAtBase decides when it is too old. `read` asks again now. */
export function useBasePrices(enabled: boolean): { base: BasePrices | null; read: () => Promise<BasePrices | null> } {
  const last = useRef<BasePrices | null>(null);
  const [, redraw] = useState(0);
  const read = async () => {
    if (!shutNow()) return last.current;
    try {
      const res = await fetch('/api/tape', { signal: AbortSignal.timeout(8000) });
      const tape = (await res.json()) as { rows: { symbol: string; tokenUsd?: number | null }[]; fetchedAt: number; error?: string };
      // A carried-over tape is not Base's price now.
      if (res.ok && !tape.error && tape.fetchedAt >= (last.current?.fetchedAt ?? 0)) {
        last.current = { prices: new Map(tape.rows.flatMap((r) => (r.tokenUsd != null ? [[r.symbol, r.tokenUsd] as const] : []))), fetchedAt: tape.fetchedAt };
      }
    } catch {
      // Kept as it was.
    }
    return last.current;
  };
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await read();
      if (!live) return;
      redraw((n) => n + 1); // also when nothing came: the last one gets older, and the market opens
      timer = setTimeout(tick, BASE_PRICE_MAX_AGE_MS / 3);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled]);
  return { base: last.current, read };
}

const PER_STOCK = 4;

/** Per stock reserve, whether its feed is paused (Coinbase's registry) or Aave paused the stock itself, and when the feed last
 *  changed; `asked` once the first read has ended, well or not. A stock whose reads failed, or that Aave prices with another feed than ours, is missing from the map. */
export function useFeeds(stocks: AaveReserve[], oracle: `0x${string}`, enabled: boolean): { feeds: Map<number, FeedStatus>; asked: boolean; readNow: (waitMs?: number) => Promise<Map<number, FeedStatus>> } {
  const config = useConfig();
  const contracts = stocks.flatMap((s) => [
    { address: FEED_REGISTRY, abi: REGISTRY_ABI, functionName: 'getOracleParams', args: [s.token], chainId: base.id },
    { address: AAVE_MAG7_SPOKE, abi: SPOKE_ABI, functionName: 'getReserveConfig', args: [BigInt(s.reserveId)], chainId: base.id },
    { address: oracle, abi: AAVE_ORACLE_ABI, functionName: 'getReserveSource', args: [BigInt(s.reserveId)], chainId: base.id },
    { address: CHAINLINK_FEEDS[s.symbol] ?? zeroAddress, abi: FEED_ABI, functionName: 'latestRoundData', chainId: base.id },
  ]) as unknown as readonly ContractFunctionParameters[];
  const decode = (read: readonly { status: string; result?: unknown }[] | undefined) => {
    const feeds = new Map<number, FeedStatus>();
    stocks.forEach((s, i) => {
      const [params, reserve, source, round] = (read ?? []).slice(i * PER_STOCK, (i + 1) * PER_STOCK).map((r) => (r.status === 'success' ? r.result : null));
      // Aave's first: with both paused it also refuses more of the stock, and the panel must not suggest adding it.
      const pausedBy = (reserve as { paused: boolean } | null)?.paused ? 'Aave' : (params as [bigint, boolean] | null)?.[1] ? 'Chainlink' : null;
      const ours = typeof source === 'string' && source.toLowerCase() === CHAINLINK_FEEDS[s.symbol]?.toLowerCase();
      // Either pause is enough by itself; "not paused" needs every read.
      if (pausedBy) feeds.set(s.reserveId, { pausedBy, updatedAtMs: 0 });
      else if (params && reserve && ours && round) feeds.set(s.reserveId, { pausedBy, updatedAtMs: Number((round as readonly bigint[])[3]) * 1000 });
    });
    return feeds;
  };
  const { data, isFetched } = useReadContracts({ contracts, query: { enabled, refetchInterval: 60_000 } });
  const readNow = async (waitMs = 15_000) => {
    const late = new Promise<undefined>((r) => setTimeout(() => r(undefined), waitMs));
    return decode(await Promise.race([readContracts(config, { contracts }).catch(() => undefined), late]));
  };
  return { feeds: decode(data), asked: isFetched, readNow };
}
