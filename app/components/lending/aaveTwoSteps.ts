'use client';

// The two-step send both Aave panels share, for a wallet that can't batch (2026-12-24; one signature is aaveOneSignature.ts):
// the exact approval of the spoke, when needed, then the spoke call, each with the Builder Code and each followed to its
// receipt. The spoke (AAVE_MAG7_SPOKE) is the only spender, never for more than `approval.amount`.
// Nothing new is asked of the wallet once the panel is gone (lib/swap/leftPage.ts): the check sits right before each call.
import { base } from 'wagmi/chains';
import { erc20Abi, getAddress, type PublicClient } from 'viem';
import { BUILDER_CODE_SUFFIX } from '@/lib/wallet/builderCode';
import { userOpOutcome } from '@/lib/wallet/userOps';
import { AAVE_MAG7_SPOKE, SPOKE_ABI } from '@/lib/lending/aaveBorrow';
import { AfterSigningError, isDecline, LeftPageError, leftAaveText, stopReason } from '@/lib/swap/leftPage';
import { TX_UNKNOWN } from '../swap/useSwapWallet';

type Hash = `0x${string}`;

/** Waits for a transaction and throws unless it did what was signed: `reverted` when it is known to have failed. */
async function waitOk(client: PublicClient, address: Hash | undefined, hash: Hash, reverted: string) {
  // For a smart account the sender is the bundler's shared account, so viem's replacement match (same
  // sender and nonce) says nothing about this call: any replacement not sent by the account is unknown.
  let byBundler = false;
  let replaced: 'cancelled' | 'replaced' | 'repriced' | null = null;
  const receipt = await client
    .waitForTransactionReceipt({
      hash,
      onReplaced: (r) => {
        replaced = r.reason;
        byBundler = !address || getAddress(r.replacedTransaction.from) !== getAddress(address);
      },
    })
    // Sent, but its receipt couldn't be read (a timeout, a failing node): unknown, never "stopped" or "declined".
    .catch(() => null);
  if (!receipt || byBundler || replaced === 'replaced') throw new AfterSigningError(TX_UNKNOWN);
  if (replaced === 'cancelled') throw new AfterSigningError(reverted);
  // A smart account's call runs inside a bundler's transaction, which can succeed while the call reverted.
  const outcome = userOpOutcome(receipt, address);
  if (outcome === 'reverted') throw new AfterSigningError(reverted);
  if (outcome === 'unknown') throw new AfterSigningError(TX_UNKNOWN);
}

export async function sendAaveTwoSteps(opts: {
  wallet: { hasLeft: () => boolean; mustBeOnScreen: () => void };
  client: PublicClient | undefined;
  address: Hash | undefined;
  /** wagmi's writeContractAsync. */
  write: (call: never) => Promise<Hash>;
  /** Exactly this much of `token` for the spoke, or null when it can already spend it (or nothing is pulled). */
  approval: { token: Hash; amount: bigint; symbol: string; text: string } | null;
  call: { functionName: 'multicall' | 'repay' | 'supply' | 'withdraw'; args: readonly unknown[] };
  /** What the panel says when the spoke call is known to have failed. */
  reverted: string;
  /** What didn't happen, for a person who left ("Nothing was borrowed."). */
  nothing: string;
  /** Where the panel is, for the notification's link. */
  href: string;
  setBusy: (b: string) => void;
}): Promise<Hash> {
  const { wallet, approval, client } = opts;
  if (!client) throw new Error('Base is not reachable right now. Try again in a moment.');
  const send = opts.write as unknown as (call: Record<string, unknown>) => Promise<Hash>;
  let approved: 'no' | 'sent' | 'mined' = 'no';
  let sent = false;
  const approvalReverted = approval ? `The ${approval.symbol} approval reverted onchain. Nothing else was sent; only the network fee was paid.` : '';
  try {
    if (approval) {
      opts.setBusy(`approve-${approval.symbol}`);
      wallet.mustBeOnScreen();
      const hash = await send({ address: approval.token, abi: erc20Abi, functionName: 'approve', args: [AAVE_MAG7_SPOKE, approval.amount], chainId: base.id, dataSuffix: BUILDER_CODE_SUFFIX });
      approved = 'sent';
      opts.setBusy('confirming');
      await waitOk(client, opts.address, hash, approvalReverted);
      approved = 'mined';
    }
    opts.setBusy('sign');
    wallet.mustBeOnScreen();
    const hash = await send({ address: AAVE_MAG7_SPOKE, abi: SPOKE_ABI, chainId: base.id, ...opts.call, dataSuffix: BUILDER_CODE_SUFFIX });
    sent = true;
    opts.setBusy('confirming');
    await waitOk(client, opts.address, hash, opts.reverted);
    return hash;
  } catch (e) {
    const msg = (e as Error).message;
    // Sent: its own words say how it ended. A known failure leaves the approval behind, on screen or not.
    if (sent) throw msg === opts.reverted && approval && approved === 'mined' ? new AfterSigningError(`${opts.reverted} Your approval of ${approval.text} for Aave stays until it is used or revoked.`) : e;
    if (!wallet.hasLeft() || msg === approvalReverted) throw e;
    throw new LeftPageError(
      leftAaveText({
        reason: approved === 'sent' ? null : stopReason(e, approved === 'no' && approval ? 'the approval' : 'the transaction'),
        nothing: opts.nothing,
        approved: approval && approved !== 'no' ? approval.text : null,
        unread: approved === 'sent',
        unsure: approved !== 'sent' && !(e instanceof LeftPageError) && !isDecline(e),
      }),
      opts.href,
    );
  }
}
