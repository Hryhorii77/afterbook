// A WalletConnect request that ended here, not in the wallet (lib/wallet/walletGuard.ts). viem wraps whatever a wallet request
// throws ("An unknown RPC error occurred."), so the panels look for this inside.

export const WALLET_STOPPED = 'You stopped waiting. If you already signed this request, check your wallet’s activity before trying again. If your wallet shows it now or later, decline it there.';
export const WALLET_RECONNECTED = 'Your wallet is connected again. If you already signed an earlier request, check your wallet’s activity first. If it still shows one, decline it. Then check the numbers and confirm once more.';
export const WALLET_SENT_EARLIER = 'An earlier request from Afterbook went through in your wallet, so this one wasn’t sent. Check your balance before trying again.';
export const WALLET_EXPIRED = 'Your wallet didn’t answer in time. If you already signed this request, check your wallet’s activity first. If your wallet still shows it, decline it there before trying again.';

export const WALLET_SETTLED = 'Nothing new was sent yet. Check the numbers and confirm once more.';

export const WALLET_LEFT = 'You left before your wallet was asked, so nothing was sent.';

export const WALLET_HELD = 'An earlier request is still on its way to your wallet, so this one wasn’t sent. Reload the page and try again.';

/** For a request the person left and nobody waits for here any more. */
export const WALLET_STILL_OPEN = 'Your wallet may still show the request you left. Signing it there still sends it; decline it there if you don’t want it. If you already signed it, check your wallet’s activity.';

export type WalletStopKind = 'held' | 'left' | 'stopped' | 'reconnected' | 'settled' | 'sent-earlier' | 'expired';
const SAID: Record<WalletStopKind, string> = { held: WALLET_HELD, left: WALLET_LEFT, stopped: WALLET_STOPPED, reconnected: WALLET_RECONNECTED, settled: WALLET_SETTLED, 'sent-earlier': WALLET_SENT_EARLIER, expired: WALLET_EXPIRED };

export class WalletStopError extends Error {
  /** `requestId`: the wallet was already asked, and may still answer (whenAnswered in walletGuard.ts). */
  constructor(readonly kind: WalletStopKind, readonly requestId: number | null = null) {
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
