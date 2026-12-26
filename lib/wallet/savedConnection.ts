// Whether this browser has a wallet to reconnect. No wallet imports: pages without wallet code read it too.

/** wagmi saves its connections in localStorage ('wagmi.store': `current` is a connection's uid, `connections` a
 *  serialized Map of them). True only when `current` names a saved connection, so a stale or cleared store doesn't
 *  download the wallet code (~495 KB) for nothing. Read without loading wagmi. */
export function hadWalletConnection(storage: Pick<Storage, 'getItem'> | undefined): boolean {
  try {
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
