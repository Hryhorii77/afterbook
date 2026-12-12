// The verdict of a swap's dry run on Base just before the wallet sees it (useSwapWallet's simulateSwapCalls,
// 2026-11-24): 'reverts' only when the node ran the calls and one failed (or raised a revert); a node that
// can't simulate is 'unknown', which never blocks a swap. Pure, for the tests.
export type DryRun = 'ok' | 'reverts' | 'unknown';

export function dryRunVerdict(outcome: { results: { status: string }[] } | { error: unknown }): DryRun {
  if ('results' in outcome) return outcome.results.length > 0 && outcome.results.every((r) => r.status === 'success') ? 'ok' : outcome.results.length === 0 ? 'unknown' : 'reverts';
  const e = outcome.error as { shortMessage?: string; details?: string } | null;
  return /revert/i.test(`${e?.shortMessage ?? ''} ${e?.details ?? ''}`) ? 'reverts' : 'unknown';
}

/** Right after an approval: whether the node has reached `target` (the approval's block), reading its head up to
 *  `tries` more times, `pauseMs` apart. False means it is still behind, and its dry run shouldn't be trusted to block
 *  a swap (2026-11-25: a lagging backup node could report a revert for a swap whose approval it hadn't seen). */
export async function reachesBlock(head: () => Promise<bigint>, target: bigint, tries = 4, pauseMs = 1000, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<boolean> {
  let now = await head();
  for (let i = 0; i < tries && now < target; i++) {
    await sleep(pauseMs);
    now = await head();
  }
  return now >= target;
}

/** A gas limit from a dry run's gasUsed: twice the higher of it and KyberSwap's own estimate for the route, plus 30k.
 *  A route's gas moves within seconds (the same GOOGLc swap 280k to 354k, a METAc one 912k to 1.015M, 2026-12-07; an
 *  NVDAc agent buy through lunarbase and aero-cl 733k at build to 1.03M two seconds later, 2026-12-12, sent with
 *  1.5x + 30k = 1.13M and reverted, as it needed about 1.25M: a swap needs about 1.2x what it uses as its limit, since
 *  each inner call only passes on part of what is left). Its gasUsed may be after refunds, and a router that runs short
 *  reports only "Call failed". KyberSwap's estimate is a floor, so one cheap moment can't set the limit alone. A limit
 *  above what is used costs nothing: only gas used is paid. */
export const gasLimitFor = (gasUsed: bigint, routeGas?: bigint): bigint =>
  (routeGas != null && routeGas > gasUsed ? routeGas : gasUsed) * BigInt(2) + BigInt(30_000);

/** An exact approval's gas limit: its gas use is steady (about 56k on USDC), so the old 1.5x + 30k is plenty, and a
 *  smaller limit keeps the ETH a wallet must hold for the trade down. */
export const approvalGasLimitFor = (gasUsed: bigint): bigint => (gasUsed * BigInt(15)) / BigInt(10) + BigInt(30_000);

/** KyberSwap's gas estimate for a route (a decimal string on the quote), or undefined when missing or not a sane number
 *  (only ever raises a limit, so anything odd is ignored, never trusted). */
export function routeGasOf(gas: string | undefined): bigint | undefined {
  if (typeof gas !== 'string' || !/^[0-9]{1,8}$/.test(gas)) return undefined;
  const g = BigInt(gas);
  return g > BigInt(0) && g <= MAX_SWAP_GAS ? g : undefined;
}

/** The most the site ever asks a wallet to allow for one swap. A dry run that would need more is left to the wallet:
 *  clamping it would send a limit the swap is sure to run out of. */
export const MAX_SWAP_GAS = BigInt(3_000_000);

/** The gas limit the site sends a plain wallet's swap with, from its own dry run just before (2026-12-07: wallets
 *  estimated with almost no margin and SNDKc buys reverted twice at 884k and 636k). Undefined leaves it to the wallet,
 *  as before: no measurement, a limit over MAX_SWAP_GAS, or a wallet whose ETH can't cover the limit at three times
 *  the current max fee (a wallet checks balance against limit times its own max fee, plus Base's L1 fee, so a higher
 *  limit should not turn a working swap into "insufficient funds"). Pure, for the tests. */
export function swapGasLimit(gasUsed: bigint | undefined, ethWei: bigint | undefined, maxFeePerGas: bigint | undefined, routeGas?: bigint): bigint | undefined {
  if (gasUsed == null || gasUsed <= BigInt(0) || ethWei == null || maxFeePerGas == null || maxFeePerGas <= BigInt(0)) return undefined;
  const limit = gasLimitFor(gasUsed, routeGas);
  if (limit > MAX_SWAP_GAS) return undefined;
  return ethWei >= limit * maxFeePerGas * BigInt(3) ? limit : undefined;
}
