import { EthereumProvider } from '@walletconnect/ethereum-provider';
import { connect, createConfig, getAccount, http, sendTransaction } from '@wagmi/core';
import { base } from '@wagmi/core/chains';
import { walletConnect } from '@wagmi/connectors';
import { afterEach, expect, it, vi } from 'vitest';
import { followWalletConnect, walletAsk } from '../lib/wallet/walletAsk';
import { walletStopOf } from '../lib/wallet/walletStop';

// walletAsk.ts under wagmi's real WalletConnect connector, which asks for the network again before every request: a panel that was gone
// kept that switch as its own, and the next page's requests were refused until a reload (found in review, 2027-01-01).
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const HASH = `0x${'ab'.repeat(32)}`;
const events = () => ({ on: () => {}, once: () => {}, off: () => {}, removeListener: () => {} });

afterEach(() => void vi.restoreAllMocks());

it('asks the wallet from the next page after a swap, and connects again after the session was dropped', async () => {
  const keys: string[] = [];
  const asked: string[] = [];
  const signer: { client: unknown; session?: { topic: string } } = {
    client: {
      request: async () => {},
      session: { keys, get: () => ({}), update: async () => {} },
      core: { relayer: { ...events(), events: events(), connected: true, restartTransport: async () => {} }, history: { events: events() } },
    },
  };
  const chainChanged = new Set<(id: string) => void>();
  const provider = {
    ...events(), on: (name: string, fn: (id: string) => void) => void (name === 'chainChanged' && chainChanged.add(fn)), events: { setMaxListeners: () => {} }, signer, accounts: [ACCOUNT], chainId: base.id,
    get session() { return signer.session && { ...signer.session, namespaces: { eip155: { accounts: [`eip155:8453:${ACCOUNT}`], methods: [], chains: ['eip155:8453'] } } }; },
    connect: async () => {
      signer.session = { topic: `t${keys.length + asked.length}` };
      keys.push(signer.session.topic);
    },
    enable: async () => [ACCOUNT],
    // As the library: it can't end a session it no longer has.
    disconnect: async () => {
      if (!keys.includes(signer.session?.topic ?? '')) throw new Error('No matching key. session topic doesn’t exist');
      signer.session = undefined;
    },
    request: async ({ method }: { method: string }) => {
      if (method === 'eth_chainId') return '0x2105';
      asked.push(method);
      if (method === 'wallet_switchEthereumChain') setTimeout(() => chainChanged.forEach((fn) => fn('0x2105')), 0); // as the library does
      return method === 'eth_sendTransaction' ? HASH : null;
    },
  };
  vi.spyOn(EthereumProvider, 'init').mockResolvedValue(provider as never);
  const config = createConfig({ chains: [base], transports: { [base.id]: http('http://localhost:1') }, connectors: [walletConnect({ projectId: 'test', showQrModal: false })], storage: null });
  await connect(config, { connector: config.connectors[0] });
  followWalletConnect(config.connectors as never);
  await new Promise((r) => setTimeout(r, 0));
  const send = () => sendTransaction(config, { to: ACCOUNT, value: 0n, gas: 21_000n, chainId: base.id });

  const [swap, basket] = [{}, {}];
  walletAsk.claim(swap);
  walletAsk.claim(swap, 'switch');
  expect(await send()).toBe(HASH);
  walletAsk.hide(swap);
  walletAsk.claim(basket);
  asked.length = 0;
  expect(await send()).toBe(HASH);
  expect(asked).toContain('wallet_switchEthereumChain'); // else this test no longer shows what it is for
  expect(asked.at(-1)).toBe('eth_sendTransaction');

  keys.length = 0;
  asked.length = 0;
  expect(walletStopOf(await send().catch((e) => e))?.kind).toBe('lost');
  await new Promise((r) => setTimeout(r, 10));
  expect(asked).toEqual([]);
  expect(getAccount(config).status).toBe('disconnected');
  await connect(config, { connector: config.connectors[0] });
  expect(await send()).toBe(HASH);
});
