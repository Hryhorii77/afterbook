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

/** A gas limit from a dry run's gasUsed: plus 50% and 30k. A KyberSwap route's gas moves by a quarter within seconds
 *  (the same GOOGLc swap 280k to 354k, a METAc one 912k to 1.015M, 2026-12-07), its gasUsed may be after refunds,
 *  and a router that runs short reports only "Call failed". A limit above what is used costs nothing. */
export const gasLimitFor = (gasUsed: bigint): bigint => (gasUsed * BigInt(15)) / BigInt(10) + BigInt(30_000);

/** The most the site ever asks a wallet to allow for one swap. A dry run that would need more is left to the wallet:
 *  clamping it would send a limit the swap is sure to run out of. */
export const MAX_SWAP_GAS = BigInt(3_000_000);

/** The gas limit the site sends a plain wallet's swap with, from its own dry run just before (2026-12-07: wallets
 *  estimated with almost no margin and SNDKc buys reverted twice at 884k and 636k). Undefined leaves it to the wallet,
 *  as before: no measurement, a limit over MAX_SWAP_GAS, or a wallet whose ETH can't cover the limit at three times
 *  the current max fee (a wallet checks balance against limit times its own max fee, plus Base's L1 fee, so a higher
 *  limit should not turn a working swap into "insufficient funds"). Pure, for the tests. */
export function swapGasLimit(gasUsed: bigint | undefined, ethWei: bigint | undefined, maxFeePerGas: bigint | undefined): bigint | undefined {
  if (gasUsed == null || gasUsed <= BigInt(0) || ethWei == null || maxFeePerGas == null || maxFeePerGas <= BigInt(0)) return undefined;
  const limit = gasLimitFor(gasUsed);
  if (limit > MAX_SWAP_GAS) return undefined;
  return ethWei >= limit * maxFeePerGas * BigInt(3) ? limit : undefined;
}
