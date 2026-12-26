import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WALLET_MARK } from '../lib/wallet/savedConnection';

// lib/wallet/wagmiConfig.ts: "a wallet is still coming back" (2026-12-26). While it is, Simple says "Loading…", not the
// sign-up buttons. The fake config does what wagmi's does: making it empties the saved connection.
let onStatus: ((status: string) => void)[] = [];
let kept: Map<string, string>;
vi.mock('@rainbow-me/rainbowkit', () => ({
  getDefaultConfig: () => {
    kept.set('wagmi.store', JSON.stringify({ state: { current: null, connections: { __type: 'Map', value: [] } } }));
    return { subscribe: (_: unknown, fn: (status: string) => void) => (onStatus.push(fn), () => {}) };
  },
}));
vi.mock('@rainbow-me/rainbowkit/wallets', () => ({
  injectedWallet: 0, rabbyWallet: 0, coinbaseWallet: 0, rainbowWallet: 0, trustWallet: 0, okxWallet: 0, zerionWallet: 0, walletConnectWallet: 0,
}));
vi.mock('../lib/wallet/baseAccountWallet', () => ({ baseAccountWallet: () => ({}) }));

/** A page load in a browser holding `kept`. */
const load = async () => {
  vi.resetModules();
  onStatus = [];
  return (await import('../lib/wallet/wagmiConfig')).isRestoringWallet;
};
const status = (s: string) => onStatus.forEach((fn) => fn(s));

describe('a saved wallet coming back', () => {
  beforeEach(() => {
    kept = new Map();
    const localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) };
    vi.stubGlobal('window', { localStorage });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is over at once when nothing was saved', async () => {
    expect((await load())()).toBe(false);
  });
  it('lasts until wagmi says connected, and a reload cut short still knows', async () => {
    kept.set('wagmi.store', JSON.stringify({ state: { current: 'u1', connections: { __type: 'Map', value: [['u1', {}]] } } }));
    let restoring = await load();
    status('connecting');
    expect(restoring()).toBe(true);
    status('connected');
    expect(restoring()).toBe(false);
    restoring = await load();
    status('connecting'); // cut short here: wagmi's own store is empty now
    restoring = await load();
    expect(restoring()).toBe(true);
  });
  it('ends, and is forgotten, when the wallet refuses or the person disconnects', async () => {
    kept.set(WALLET_MARK, '1');
    const restoring = await load();
    status('disconnected');
    expect(restoring()).toBe(false);
    expect((await load())()).toBe(false);
  });
  it('a browser that blocks storage only loses the hint', async () => {
    vi.stubGlobal('window', { get localStorage() { throw new Error('blocked'); } });
    expect((await load())()).toBe(false);
    expect(() => status('connected')).not.toThrow();
  });
});
