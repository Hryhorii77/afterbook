import { describe, expect, it } from 'vitest';
import { WALLET_MARK, hadWalletConnection } from '../lib/wallet/savedConnection';

// What wagmi writes to localStorage['wagmi.store'] (@wagmi/core createConfig partialize: connections as a serialized Map
// of uid -> connection, current = a uid), read on light pages to decide whether to reconnect quietly.
const store = (current: unknown, uids: string[]) => ({
  getItem: () =>
    JSON.stringify({
      state: { connections: { __type: 'Map', value: uids.map((u) => [u, { accounts: ['0x1'], chainId: 8453, connector: { id: 'x', name: 'x', type: 'x', uid: u } }]) }, chainId: 8453, current },
      version: 2,
    }),
});

describe('hadWalletConnection', () => {
  it('is true only when current names a saved connection', () => {
    expect(hadWalletConnection(store('abc', ['abc']))).toBe(true);
    expect(hadWalletConnection(store('abc', ['def']))).toBe(false); // stale current
    expect(hadWalletConnection(store('abc', []))).toBe(false); // connections cleared
    expect(hadWalletConnection(store(null, ['abc']))).toBe(false); // disconnected
    expect(hadWalletConnection(store('', ['']))).toBe(false);
  });
  it('is true with our mark while wagmi has emptied its store (a reload before the wallet answered)', () => {
    const emptied = store(null, []).getItem();
    const storage = (mark: string | null) => ({ getItem: (k: string) => (k === WALLET_MARK ? mark : emptied) });
    const daysAgo = (d: number) => String(Date.now() - d * 86_400_000);
    expect(hadWalletConnection(storage(daysAgo(1)))).toBe(true);
    expect(hadWalletConnection(storage(daysAgo(31)))).toBe(false);
    expect(hadWalletConnection(storage('junk'))).toBe(false);
    expect(hadWalletConnection(storage(null))).toBe(false);
  });
  it('is false with nothing saved, unreadable JSON or no storage', () => {
    expect(hadWalletConnection({ getItem: () => null })).toBe(false);
    expect(hadWalletConnection({ getItem: () => '{not json' })).toBe(false);
    expect(hadWalletConnection({ getItem: () => JSON.stringify({ state: { current: 'abc' } }) })).toBe(false);
    expect(hadWalletConnection(undefined)).toBe(false);
  });
});
