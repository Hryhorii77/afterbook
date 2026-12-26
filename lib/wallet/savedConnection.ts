// Whether this browser has a wallet to reconnect. No wallet imports: pages without wallet code read it too.

/** Our own note that a wallet is connected, because wagmi empties its saved connection on every load until the wallet has
 *  answered: a second reload or a new tab in that time would find nothing saved. The time a
 *  wallet was last connected (wagmiConfig.ts), removed only by our own Disconnect buttons: a wallet that goes away by itself
 *  (locked, say) looks the same to wagmi as one disconnected for good, and wagmi tries it again on the next load. After 30
 *  days without a connection it no longer counts. */
export const WALLET_MARK = 'afterbook-wallet-connected';
const MARK_LASTS_MS = 30 * 24 * 60 * 60 * 1000;

export function markWallet() {
  try {
    window.localStorage.setItem(WALLET_MARK, String(Date.now()));
  } catch {
    // Storage is blocked: the next load just can't tell that a wallet is coming back.
  }
}

/** For every Disconnect button, called before wagmi's disconnect(), so another wallet that stays connected marks itself. */
export function forgetWallet() {
  try {
    window.localStorage.removeItem(WALLET_MARK);
  } catch {
    // Nothing was saved either.
  }
}

/** wagmi saves its connections in localStorage ('wagmi.store': `current` is a connection's uid, `connections` a
 *  serialized Map of them). True only with our mark, or when `current` names a saved connection, so a
 *  stale or cleared store doesn't download the wallet code (~495 KB) for nothing. Read without loading wagmi. */
export function hadWalletConnection(storage: Pick<Storage, 'getItem'> | undefined): boolean {
  try {
    if (Date.now() - Number(storage?.getItem(WALLET_MARK) ?? 0) < MARK_LASTS_MS) return true;
    const raw = storage?.getItem('wagmi.store');
    if (!raw) return false;
    const state = (JSON.parse(raw) as { state?: { current?: unknown; connections?: { value?: unknown } } })?.state;
    const current = state?.current;
    const saved = state?.connections?.value;
    if (typeof current !== 'string' || !current || !Array.isArray(saved)) return false;
    return saved.some((entry) => Array.isArray(entry) && entry[0] === current);
  } catch {
    return false;
  }
}
