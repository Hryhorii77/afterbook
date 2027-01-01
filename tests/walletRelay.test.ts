import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignClient } from '@walletconnect/sign-client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
// @ts-expect-error ws comes with the WalletConnect library, without its types
import { WebSocketServer } from 'ws';
import { createWalletAsk, LONG_AWAY_MS, type WcProvider } from '../lib/wallet/walletAsk';
import { ifSignedLate, walletStopOf } from '../lib/wallet/walletStop';

// walletAsk.ts on the real WalletConnect library, with a relay on this computer and a scripted wallet that has no keys. The other tests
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
let confirms = true;
relay.on('connection', (ws) => {
  const topics = (ws.topics = new Set<string>());
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw)) as { id: number; method?: string; params: { topic: string; topics?: string[]; message: string; tag?: number } };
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
    if (confirms || m.params.tag !== 1108) ws.send(JSON.stringify({ id: m.id, jsonrpc: '2.0', result }));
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
  let answers = true;
  let last = { topic: '', id: 0 };
  wallet.on('session_proposal', (p) => void wallet.approve({ id: p.id, namespaces: { eip155: { ...NS.eip155, accounts: [`eip155:8453:${ACCOUNT}`] } } }));
  wallet.on('session_request', (e) => {
    asked++;
    last = e;
    if (answers) void wallet.respond({ topic: e.topic, response: { id: e.id, jsonrpc: '2.0', result: HASH } });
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
  const opened: string[] = [];
  vi.stubGlobal('localStorage', { getItem: () => '{"href":"rabby://"}', setItem: () => {}, removeItem: () => {} });
  const asks = createWalletAsk({ hidden: () => hidden, onChange: (fn: () => void) => void (change = fn), open: (url: string) => void opened.push(url), onPhone: true });
  asks.follow(provider as unknown as WcProvider);
  const restart = () => site.core.relayer.restartTransport();

  // Two trips to the wallet and back before it approves: "Continue in Rabby" stayed up for good.
  const { uri, approval } = await site.connect({ optionalNamespaces: NS });
  await restart();
  await restart();
  const approved = approval();
  await wallet.pair({ uri: uri! });
  signer.session = await approved;

  const ask = () => (provider as unknown as WcProvider).request({ method: 'eth_sendTransaction', params: [{ from: ACCOUNT, to: ACCOUNT }] });
  for (const died of ['', 'alive', 'closed', 'silent', 'unconfirmed', 'alive']) {
    const socket = (site.core.relayer.provider as unknown as { connection: { socket: Record<string, () => void> } }).connection.socket;
    if (died === 'closed') {
      const gone = new Promise((done) => site.core.relayer.events.once('relayer_disconnect', done));
      relay.clients.forEach((c) => c.topics?.has(signer.session!.topic) && c.terminate());
      await gone;
    }
    if (died === 'silent') for (const f of ['send', 'close', 'onmessage']) socket[f] = () => {}; // looks open, is dead
    if (died && died !== 'unconfirmed') {
      const left = Date.now();
      hidden = true;
      change();
      const now = vi.spyOn(Date, 'now').mockReturnValue(left + LONG_AWAY_MS); // away long enough for the connection to be renewed
      hidden = false;
      change();
      now.mockRestore();
    }
    // The relay delivers a request but its confirmation never comes back (the owner's iPhone, 2026-12-31).
    confirms = died !== 'unconfirmed';
    const before = asked;
    opened.length = 0;
    const got = await Promise.race([ask(), sleep(9_000).then(() => 'no answer')]);
    expect([died, got, asked - before]).toEqual([died, HASH, 1]);
    confirms = true;
  }

  // Dead after a short trip away, so it wasn't renewed: Cancel renews it, and the next try goes through.
  const dead = (site.core.relayer.provider as unknown as { connection: { socket: Record<string, () => void> } }).connection.socket;
  for (const f of ['send', 'close', 'onmessage']) dead[f] = () => {};
  const lost = ask().catch((e) => e);
  await sleep(300);
  asks.shown()!.cancel();
  expect(walletStopOf(await lost)?.kind).toBe('stopped');
  expect(await Promise.race([ask(), sleep(9_000).then(() => 'no answer')])).toBe(HASH);

  // Signed while the connection died unnoticed: back on the page, the answer is heard without a tap.
  answers = false;
  const askedBefore = asked;
  const unheard = ask();
  while (asked === askedBefore) await sleep(50); // the wallet shows its next request a second after the last
  const died = (site.core.relayer.provider as unknown as { connection: { socket: Record<string, () => void> } }).connection.socket;
  for (const f of ['send', 'close', 'onmessage']) died[f] = () => {};
  hidden = true;
  change();
  await wallet.respond({ topic: last.topic, response: { id: last.id, jsonrpc: '2.0', result: HASH } });
  hidden = false;
  change();
  expect(await Promise.race([unheard, sleep(12_000).then(() => 'no answer')])).toBe(HASH);

  // The same with a wallet that waits for the person: it opens by itself, once, for this very request.
  answers = false;
  confirms = false;
  opened.length = 0;
  const waiting = ask();
  await sleep(1_200);
  expect(opened).toHaveLength(1);
  expect(opened[0]).toMatch(/^rabby:\/\/wc\?requestId=\d+&sessionTopic=/);
  expect(asks.shown()).toMatchObject({ kind: 'trade', canOpen: true });
  asks.shown()!.cancel();
  const error = await waiting.catch((e) => e);
  expect(walletStopOf(error)?.kind).toBe('stopped');
  expect(asks.shown()).toBeNull();
  // Signed after all: whoever asked still hears it.
  const late = new Promise((resolve) => ifSignedLate(error, resolve));
  await sleep(500); // the connection Cancel renews
  confirms = true;
  void wallet.respond({ topic: last.topic, response: { id: last.id, jsonrpc: '2.0', result: HASH } });
  expect(await Promise.race([late, sleep(5_000)])).toBe(HASH);
}, 60_000);
