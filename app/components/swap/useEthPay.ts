'use client';

// The wallet reads a stock buy paid with ETH needs (2026-12-13, lib/swap/ethPay.ts): the connected wallet's ETH on
// Base, and how much of it Max keeps back for the network fee, from the current fees rather than a guess.
import { useEffect, useState } from 'react';
import { useAccount, useBalance, usePublicClient } from 'wagmi';
import { base } from 'wagmi/chains';
import { parseAbi } from 'viem';
import { ethGasReserve, readEthUsd, MIN_ETH_RESERVE_WEI, RESERVE_L1_BYTES } from '@/lib/swap/ethPay';
import { gasLimitFor } from '@/lib/swap/dryRun';

/** Base's GasPriceOracle predeploy: `getL1FeeUpperBound(size)` is the most the L1 data fee can be for that many bytes. */
const GAS_PRICE_ORACLE = '0x420000000000000000000000000000000000000F' as const;
const oracleAbi = parseAbi(['function getL1FeeUpperBound(uint256 unsignedTxSize) view returns (uint256)']);

/** The connected wallet's ETH on Base (wei), a refetch, and whether the read has failed with nothing read yet (it stays true
 *  through later tries, until one works). */
export function useEthBalance(enabled: boolean) {
  const { address } = useAccount();
  const { data, refetch, errorUpdateCount } = useBalance({ address, chainId: base.id, query: { enabled: enabled && !!address } });
  return { ethBalance: data?.value, refetchEth: refetch, ethFailed: !data && errorUpdateCount > 0 };
}

/** USD per ETH, read in the browser (readEthUsd: Chainlink cross-checked with the pool), every 30 s while `enabled`. Only
 *  turns typed dollars into an amount of ETH: the build and the browser's own checks each read the price again. */
export function useEthPrice(enabled: boolean): { ethUsd: number | null; failed: boolean } {
  const client = usePublicClient({ chainId: base.id });
  const [state, setState] = useState<{ ethUsd: number | null; failed: boolean }>({ ethUsd: null, failed: false });
  useEffect(() => {
    if (!enabled || !client) return;
    let cancelled = false;
    let readAt = 0;
    const load = () =>
      readEthUsd(client).then(
        (ethUsd) => {
          if (cancelled) return;
          readAt = Date.now();
          setState({ ethUsd, failed: false });
        },
        // One failed refresh keeps a price still under 45 s old: it must not lock the amount while someone types.
        () => !cancelled && Date.now() - readAt > 45_000 && setState({ ethUsd: null, failed: true }),
      );
    void load();
    const every = setInterval(load, 30_000);
    // A phone pauses a tab in the background: an old price must not size an amount when the person comes back.
    const back = () => {
      if (document.visibilityState !== 'visible' || Date.now() - readAt < 60_000) return;
      setState({ ethUsd: null, failed: false });
      void load();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      cancelled = true;
      clearInterval(every);
      document.removeEventListener('visibilitychange', back);
      setState({ ethUsd: null, failed: false }); // nor when ETH is chosen again later
    };
  }, [enabled, client]);
  return state;
}

/** The ETH Max keeps back for the swap's fee (ethGasReserve): the gas limit the site would send for this route (twice
 *  KyberSwap's estimate plus 30k; 1.5M before there is a route) at three times the current max fee, plus twice the L1
 *  data fee bound, never under 0.0002 ETH. Re-read every 30 s while `enabled`; the floor until the first read. */
export function useEthReserve(enabled: boolean, routeGas: bigint | undefined): bigint {
  const client = usePublicClient({ chainId: base.id });
  const [fees, setFees] = useState<{ maxFee?: bigint; l1?: bigint }>({});
  useEffect(() => {
    if (!enabled || !client) return;
    let cancelled = false;
    const load = async () => {
      const [f, l1] = await Promise.all([
        client.estimateFeesPerGas().catch(() => null),
        client.readContract({ address: GAS_PRICE_ORACLE, abi: oracleAbi, functionName: 'getL1FeeUpperBound', args: [RESERVE_L1_BYTES] }).catch(() => undefined),
      ]);
      if (!cancelled) setFees({ maxFee: f?.maxFeePerGas ?? undefined, l1 });
    };
    void load();
    const every = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(every);
    };
  }, [enabled, client]);
  if (!enabled) return MIN_ETH_RESERVE_WEI;
  return ethGasReserve(routeGas != null ? gasLimitFor(routeGas) : undefined, fees.maxFee, fees.l1);
}
