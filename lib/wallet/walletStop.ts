// A WalletConnect request that ended here, not in the wallet (lib/wallet/walletAsk.ts). viem wraps whatever a wallet request
// throws ("An unknown RPC error occurred."), so the panels look for this inside.

export const WALLET_STOPPED = 'You cancelled. If you already signed this request, check your wallet’s activity before trying again. If your wallet shows it now or later, decline it there.';
export const WALLET_EXPIRED = 'Your wallet didn’t answer in time. If you already signed this request, check your wallet’s activity first. If your wallet still shows it, decline it there before trying again.';
/** The panel went away or the wallet changed account in the seconds a new connection took: it was never sent. */
export const WALLET_UNSENT = 'The page or your account changed before your wallet was asked, so this wasn’t sent. Review it and try again.';
/** Cancelled in those same seconds. */
export const WALLET_EARLY = 'You cancelled before your wallet was asked, so this request wasn’t sent.';
/** WalletConnect's session is over. */
export const WALLET_LOST = 'Your wallet’s connection has ended, so this request wasn’t sent. Connect your wallet again.';

const SAID = { stopped: WALLET_STOPPED, expired: WALLET_EXPIRED, unsent: WALLET_UNSENT, early: WALLET_EARLY, lost: WALLET_LOST };
/** What was asked: an approval, one that takes a permission away, any other transaction, or something that moves nothing. */
export type AskKind = 'approve' | 'revoke' | 'trade' | 'other';

export class WalletStopError extends Error {
  /** `late`: the transaction's hash if it is signed after all while this page is open (null: a one-signature batch). It never fails.
   *  `declined`: the wallet refused it after all. */
  constructor(readonly kind: keyof typeof SAID, readonly asked: AskKind = 'other', readonly late: Promise<`0x${string}` | null> | null = null, readonly declined: Promise<void> | null = null) {
    super(SAID[kind]);
    this.name = 'WalletStopError';
  }
}

export function walletStopOf(e: unknown): WalletStopError | null {
  let at = e as { cause?: unknown } | null | undefined;
  for (let depth = 0; at && typeof at === 'object' && depth < 10; depth++) {
    if (at instanceof WalletStopError) return at;
    at = at.cause as typeof at;
  }
  return null;
}

/** After a transaction ended here while the wallet still had it: `fn` runs if it is signed after all, so whoever asked can still
 *  write it down. */
export const ifSignedLate = (e: unknown, fn: (hash: `0x${string}` | null) => void) => void walletStopOf(e)?.late?.then(fn);
/** And `fn` if the wallet refuses it after all: it can't be signed any more. */
export const ifDeclinedLate = (e: unknown, fn: () => void) => void walletStopOf(e)?.declined?.then(fn);
