'use client';

// Follows one plain transaction to its end: the Aave panels' two steps (lending/aaveTwoSteps.ts) and the Basis Tilt deposit.
import { getAddress, type PublicClient } from 'viem';
import { AfterSigningError } from '@/lib/swap/leftPage';
import { userOpOutcome } from '@/lib/wallet/userOps';
import { TX_UNKNOWN } from './useSwapWallet';

type Hash = `0x${string}`;

/** Waits for a transaction and throws unless it did what was signed: `reverted` when it is known to have failed. Returns the
 *  mined hash, which differs from `hash` when the wallet sped it up. */
export async function waitOk(client: PublicClient, address: Hash | undefined, hash: Hash, reverted: string): Promise<Hash> {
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
  return receipt.transactionHash;
}
