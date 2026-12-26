import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WALLET_MARK, forgetWallet } from '../lib/wallet/savedConnection';

// lib/wallet/wagmiConfig.ts: "a wallet is still coming back" (2026-12-26). While it is, Simple says "Loading…", not the
// sign-up buttons. The fake config does what wagmi's does: making it empties the saved connection.
type State = { status: string; current: string | null; connections: Map<string, { connector: { emitter?: object } }> };
let config: ReturnType<typeof fakeConfig>;
const fakeConfig = () => {
  const subs: [(s: State) => unknown, (now: never, before: never) => void][] = [];
  const c = {
    state: { status: 'disconnected', current: null, connections: new Map() } as State,
    subscribe: (pick: (s: State) => unknown, fn: (now: never, before: never) => void) => (subs.push([pick, fn]), () => {}),
    setState: (next: (s: State) => State) => {
      const before = c.state;
      c.state = next(before);
      const now = c.state;
      for (const [pick, fn] of subs) if (pick(now) !== pick(before)) fn(pick(now) as never, pick(before) as never);
    },
  };
  return c;
};
let kept: Map<string, string>;
vi.mock('@rainbow-me/rainbowkit', () => ({
  getDefaultConfig: () => {
    kept.set('wagmi.store', JSON.stringify({ state: { current: null, connections: { __type: 'Map', value: [] } } }));
    return (config = fakeConfig());
  },
}));
vi.mock('@rainbow-me/rainbowkit/wallets', () => ({
  injectedWallet: 0, rabbyWallet: 0, coinbaseWallet: 0, rainbowWallet: 0, trustWallet: 0, okxWallet: 0, zerionWallet: 0, walletConnectWallet: 0,
}));
vi.mock('../lib/wallet/baseAccountWallet', () => ({ baseAccountWallet: () => ({}) }));

/** A page load in a browser holding `kept`. */
const load = async () => {
  vi.resetModules();
  return (await import('../lib/wallet/wagmiConfig')).isRestoringWallet;
};
const status = (s: string) => config.setState((x) => ({ ...x, status: s }));
/** A wallet that answered (wagmi's connectors have an emitter; one read from storage doesn't). */
const answers = (s: string, connector: { emitter?: object } = { emitter: {} }) =>
  config.setState((x) => ({ ...x, status: s, current: 'u2', connections: new Map([['u2', { connector }]]) }));
const disconnects = () => config.setState((x) => ({ ...x, status: 'disconnected', current: null, connections: new Map() }));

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
    answers('connected');
    expect(restoring()).toBe(false);
    restoring = await load();
    status('connecting'); // cut short here: wagmi's own store is empty now
    restoring = await load();
    expect(restoring()).toBe(true);
  });
  it('a wallet that did not come back (locked) is still expected on the next load', async () => {
    kept.set(WALLET_MARK, String(Date.now()));
    const restoring = await load();
    answers('reconnecting', {}); // read from storage, not answered
    disconnects();
    expect(restoring()).toBe(false);
    expect((await load())()).toBe(true);
  });
  it('a wallet that goes away by itself while the page is open is still expected; our Disconnect forgets it', async () => {
    await load();
    answers('connected');
    disconnects(); // what wagmi does when an extension locks and reports no accounts
    expect((await load())()).toBe(true);
    answers('connected');
    forgetWallet();
    disconnects();
    expect((await load())()).toBe(false);
  });
  it('starts again when wagmi re-reads a store another tab emptied, and ends with that reconnect', async () => {
    const restoring = await load();
    answers('connected');
    config.setState((x) => ({ ...x, current: null, connections: new Map() })); // the re-read: status unchanged
    expect(restoring()).toBe(true);
    status('connecting');
    expect(restoring()).toBe(true);
    answers('connected');
    expect(restoring()).toBe(false);
    disconnects();
    expect(restoring()).toBe(false);
  });
  it('a wallet that answers after a cancelled connect is connected; one only read from storage is not', async () => {
    await load();
    answers('disconnected', {});
    expect(config.state.status).toBe('disconnected');
    disconnects();
    answers('disconnected');
    expect(config.state.status).toBe('connected');
  });
  it('a browser that blocks storage only loses the hint', async () => {
    vi.stubGlobal('window', { get localStorage() { throw new Error('blocked'); } });
    expect((await load())()).toBe(false);
    expect(() => answers('connected')).not.toThrow();
  });
});
