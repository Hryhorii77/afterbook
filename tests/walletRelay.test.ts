import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignClient } from '@walletconnect/sign-client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
// @ts-expect-error ws comes with the WalletConnect library, without its types
import { WebSocketServer } from 'ws';
import { createWalletGuard, type WcConnector, type WcProvider } from '../lib/wallet/walletGuard';

// The guard on the real WalletConnect library, with a relay on this computer and a scripted wallet that has no keys. The other tests
// fake the library, which is how a page that could send but heard no answer after its second restart went live (2026-12-31).
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const HASH = `0x${'ab'.repeat(32)}`;
const NS = { eip155: { chains: ['eip155:8453'], methods: ['eth_sendTransaction'], events: ['accountsChanged'] } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Socket {
  topics?: Set<string>;
  on(event: 'message', fn: (raw: unknown) => void): void;
  send(text: string): void;
  terminate(): void;
}
const http = createServer();
const relay = new WebSocketServer({ server: http }) as { clients: Set<Socket>; on(event: 'connection', fn: (ws: Socket) => void): void };
let ids = 1;
relay.on('connection', (ws) => {
  const topics = (ws.topics = new Set<string>());
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw)) as { id: number; method?: string; params: { topic: string; topics?: string[]; message: string } };
    if (!m.method) return;
    const push = (to: Socket, topic: string, message: string) => to.send(JSON.stringify({ id: Date.now() * 1000 + ids++, jsonrpc: '2.0', method: 'irn_subscription', params: { id: topic, data: { topic, message, publishedAt: Date.now() } } }));
    let result: unknown = true;
    if (m.method === 'irn_subscribe' || m.method === 'irn_batchSubscribe') {
      const all = m.params.topics ?? [m.params.topic];
      result = m.params.topics ?? m.params.topic;
      for (const t of all) {
        topics.add(t);
        for (const x of kept.filter((k) => k.topic === t && k.from !== ws)) setTimeout(() => push(ws, t, x.message), 5);
      }
    } else if (m.method === 'irn_publish') {
      kept.push({ topic: m.params.topic, message: m.params.message, from: ws });
      relay.clients.forEach((c) => c !== ws && c.topics?.has(m.params.topic) && push(c, m.params.topic, m.params.message));
    }
    ws.send(JSON.stringify({ id: m.id, jsonrpc: '2.0', result }));
  });
});
const kept: { topic: string; message: string; from: Socket }[] = [];

function memory() {
  const m = new Map<string, string>();
  return {
    getKeys: async () => [...m.keys()],
    getEntries: async () => [...m].map(([k, v]) => [k, JSON.parse(v)]),
    getItem: async (k: string) => (m.has(k) ? JSON.parse(m.get(k)!) : undefined),
    setItem: async (k: string, v: unknown) => void m.set(k, JSON.stringify(v)),
    removeItem: async (k: string) => void m.delete(k),
  };
}
const client = (name: string) =>
  SignClient.init({
    projectId: 'test', relayUrl: `ws://localhost:${(http.address() as AddressInfo).port}`, logger: 'silent', storage: memory() as never, customStoragePrefix: name, telemetryEnabled: false,
    metadata: { name, description: '', url: 'https://example.org', icons: [] },
  });

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  await new Promise<void>((done) => http.listen(0, done));
});
afterAll(() => {
  relay.clients.forEach((c) => c.terminate());
  http.close();
  vi.unstubAllGlobals();
});

it('hears the wallet after every return to the page, and while connecting', async () => {
  const site = await client('site');
  const wallet = await client('wallet');
  let asked = 0;
  wallet.on('session_proposal', (p) => void wallet.approve({ id: p.id, namespaces: { eip155: { ...NS.eip155, accounts: [`eip155:8453:${ACCOUNT}`] } } }));
  wallet.on('session_request', (e) => {
    asked++;
    void wallet.respond({ topic: e.topic, response: { id: e.id, jsonrpc: '2.0', result: HASH } });
  });

  const signer: { client: unknown; session?: { topic: string } } = { client: site };
  const provider = {
    get session() { return signer.session && site.session.keys.includes(signer.session.topic) ? site.session.get(signer.session.topic) : undefined; },
    accounts: [ACCOUNT], modal: {}, signer,
    request: (request: { method: string; params: unknown }) => site.request({ topic: signer.session!.topic, chainId: 'eip155:8453', request }),
    connect: async () => {},
  };
  let hidden = false;
  let change = () => {};
  const guard = createWalletGuard({
    chainId: 8453, connection: () => ({ accounts: [ACCOUNT], chainId: 8453 }), connectElsewhere: async () => {}, onRun: () => {},
    page: { path: () => '/', hidden: () => hidden, onChange: (fn) => void (change = fn), open: () => {}, onPhone: true },
  });
  const connector = { uid: 'u1', type: 'walletConnect', getProvider: async () => provider, getAccounts: async () => [ACCOUNT], getChainId: async () => 8453, isAuthorized: async () => true, onDisconnect: () => {} };
  guard.install(connector as unknown as WcConnector);
  await connector.getProvider();
  const restart = () => site.core.relayer.restartTransport();

  // Two trips to the wallet and back before it approves: "Continue in Rabby" stayed up for good.
  const { uri, approval } = await site.connect({ optionalNamespaces: NS });
  await restart();
  await restart();
  const approved = approval();
  await wallet.pair({ uri: uri! });
  signer.session = await approved;

  for (const died of ['', 'alive', 'closed', 'silent', 'alive']) {
    const socket = (site.core.relayer.provider as unknown as { connection: { socket: Record<string, () => void> } }).connection.socket;
    if (died === 'closed') socket.close();
    if (died === 'silent') for (const f of ['send', 'close', 'onmessage']) socket[f] = () => {}; // looks open, is dead
    if (died) {
      hidden = true;
      change();
      await sleep(3_050); // away long enough for the guard to renew the connection
      hidden = false;
      change();
    }
    const before = asked;
    const got = await Promise.race([(provider as unknown as WcProvider).request({ method: 'eth_sendTransaction', params: [{ from: ACCOUNT, to: ACCOUNT }] }), sleep(9_000).then(() => 'no answer')]);
    expect([died, got, asked - before]).toEqual([died, HASH, 1]);
  }
}, 60_000);
