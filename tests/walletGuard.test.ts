import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACK_MS, BACK_MS, createWalletGuard, RESTART_MS, UNSEEN_MS, walletLink, type LateAnswer, type WcConnector, type WcProvider } from '../lib/wallet/walletGuard';
import { createWalletClient, custom, encodeFunctionData, erc20Abi, stringToHex } from 'viem';
import { base } from 'viem/chains';
import { BUILDER_CODE_SUFFIX } from '../lib/wallet/builderCode';
import { askWithPanel, askingForRun, askingFrom, askingUnlisted, carryOnlyWhen, signs, signsTyped, takeAsking } from '../lib/wallet/stillHere';
import { noteOpen, openRequestsOf } from '../lib/wallet/openRequests';
import { walletStopOf, WalletStopError } from '../lib/wallet/walletStop';
import { isDecline } from '../lib/swap/leftPage';

// A WalletConnect wallet on the same phone, with the library's own order of events: the request is written down, then taken by
// the relay, then answered. Nothing here reaches a network.
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const HASH = `0x${'ab'.repeat(32)}`;
const TX = { method: 'eth_sendTransaction', params: [{ from: ACCOUNT, to: '0x2222222222222222222222222222222222222222' }] };

function setup(values: { id: number; response?: { result?: unknown } }[] = [], beforeCount = () => Promise.resolve()) {
  const connection = { uid: 'u1' };
  const relay = new EventEmitter();
  const history = new EventEmitter();
  const w = {
    relayUp: true, pongs: true, hidden: false, path: '/simple/NVDAc', count: 7, stuckDelete: false, onDisconnect: () => {}, nextAccount: ACCOUNT, ids: 100,
    asked: [] as { id: number; method: string; answer: (r: { result?: unknown; error?: { code: number; message: string } }) => void; fail: (e: Error) => void }[],
    opened: [] as string[], restarts: 0, connects: 0, disconnects: 0, accepts: true,
    slowNote: null as (() => void) | null, connectWorks: true, onRestart: () => {}, change: () => {},
  };
  const newSession = (topic: string, account = ACCOUNT) => ({ topic, namespaces: { eip155: { accounts: [`eip155:8453:${account}`] } }, expiry: Date.now() / 1000 + 86_400, peer: { metadata: { name: 'Rabby', redirect: { native: 'rabby://' } } } });
  const sessions = new Map<string, ReturnType<typeof newSession> & { sessionConfig?: object }>([['t1', newSession('t1')]]);
  const client = {
    async request(args: { topic: string; request?: { method: string } }) {
      const id = ++w.ids;
      const method = args.request!.method;
      const done = new Promise((resolve, reject) => {
        w.asked.push({
          id, method, fail: reject,
          answer: (response) => {
            history.emit('history_updated', { id, response });
            if (response.error) reject(Object.assign(new Error(response.error.message), response.error));
            else resolve(response.result);
          },
        });
      });
      done.catch(() => {});
      const noted = () => {
        history.emit('history_created', { id, request: { method: 'wc_sessionRequest', params: { request: { method } } } });
        if (w.relayUp && w.accepts) relay.emit('relayer_publish', { topic: args.topic, tag: 1108, tvf: { correlationId: id } });
      };
      if (w.slowNote) w.slowNote = noted;
      else noted();
      return done;
    },
    async ping({ topic }: { topic: string }) {
      if (!w.relayUp) return new Promise<void>(() => {});
      relay.emit('relayer_publish', { topic, tag: 1114 });
      if (!w.pongs) return new Promise<void>(() => {});
    },
    async disconnect({ topic }: { topic: string }) {
      w.disconnects++;
      w.onDisconnect();
      if (w.stuckDelete) return new Promise<void>(() => {});
      sessions.delete(topic);
    },
    session: { get keys() { return [...sessions.keys()]; }, get: (t: string) => sessions.get(t)!, update: async (t: string, next: object) => void sessions.set(t, { ...sessions.get(t)!, ...next }) },
    engine: { deleteSession: ({ topic }: { topic: string }) => (w.stuckDelete ? new Promise<void>(() => {}) : Promise.resolve(void sessions.delete(topic))) },
    core: { relayer: { events: relay, restartTransport: async () => { w.restarts++; w.onRestart(); } }, history: { events: history, values } },
  };
  const signer = { client, session: sessions.get('t1') as unknown, cleanup: async () => {} };
  const provider = {
    get session() { return signer.session && sessions.get((signer.session as { topic: string }).topic); },
    accounts: [ACCOUNT], modal: {}, signer,
    request: async (args: { method: string }) => {
      if (args.method === 'eth_chainId') return '0x2105';
      return client.request({ topic: 't1', request: args });
    },
    connect: async () => {
      w.connects++;
      if (!w.connectWorks) throw new Error('Connection request reset. Please try again.');
      sessions.set('t2', newSession('t2', w.nextAccount));
      signer.session = sessions.get('t2');
    },
  };
  const connector = {
    uid: 'u1', type: 'walletConnect', getProvider: async () => provider, getAccounts: async () => (provider.session ? [ACCOUNT] : []),
    getChainId: async () => (provider.session ? 8453 : 1), isAuthorized: async () => true, onDisconnect: vi.fn(),
  };
  const runs: LateAnswer[] = [];
  const client2 = client as unknown as { on: (e: string, fn: (x: unknown) => void) => void };
  const signed = new EventEmitter();
  client2.on = (e, fn) => void signed.on(e, fn);
  /** The wallet says which account it uses now, without updating the session. */
  const announces = (account: string) => signed.emit('session_event', { topic: 't1', params: { event: { name: 'accountsChanged', data: [`eip155:8453:${account}`] } } });
  const guard = createWalletGuard({
    chainId: 8453, connection: (uid) => (uid === connection.uid ? { accounts: [ACCOUNT], chainId: 8453 } : null), txCount: async () => (await beforeCount(), w.count), connectElsewhere: async () => {}, onRun: (late) => void runs.push(late),
    page: { path: () => w.path, onOther: () => {}, hidden: () => w.hidden, onChange: (fn) => (w.change = fn), open: (url) => w.opened.push(url), onPhone: true },
  });
  const inner = connector.onDisconnect;
  guard.install(connector as unknown as WcConnector);
  const page = (hidden: boolean) => { w.hidden = hidden; w.change(); };
  /** The wallet ended the session: the library forgets it and its accounts. */
  const walletEnds = () => { sessions.clear(); signer.session = undefined; };
  return { w, guard, connection, provider: provider as unknown as WcProvider, connector, inner, page, walletEnds, sessions, runs, announces };
}
type Rig = ReturnType<typeof setup>;
const pass = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
};
/** Asks and keeps the outcome readable. */
const send = (r: Rig, args: { method: string; params?: unknown } = TX) => {
  const out: { value?: unknown; error?: unknown; over?: boolean } = {};
  // As wagmi does: the provider always comes from the connector.
  r.connector.getProvider().then((p) => (p as unknown as WcProvider).request(args)).then((v) => Object.assign(out, { value: v, over: true }), (e) => Object.assign(out, { error: e, over: true }));
  return out;
};
const stopKind = (e: unknown) => walletStopOf(e)?.kind;

let kept: Map<string, string>;
beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  kept = new Map([['afterbook-open-requests', '[]']]); // the list is kept in memory too, for private mode
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a healthy wallet', () => {
  it('opens only after the relay took the request, once, and its answer comes back', async () => {
    const r = setup();
    r.w.accepts = false;
    const out = send(r);
    await pass();
    expect(r.w.asked).toHaveLength(1);
    expect(r.w.opened).toEqual([]);
    (r.provider.signer.client.core.relayer.events as unknown as EventEmitter).emit('relayer_publish', { topic: 't1', tag: 1108, tvf: { correlationId: r.w.asked[0].id } });
    await pass();
    expect(r.w.opened).toHaveLength(1);
    expect(r.w.opened[0]).toContain(`requestId=${r.w.asked[0].id}&sessionTopic=t1`);
    expect(r.guard.shown()).toMatchObject({ step: 'sent', wallet: 'Rabby', canOpen: true });
    r.w.asked[0].answer({ result: HASH });
    await pass();
    expect(out.value).toBe(HASH);
    expect(r.guard.shown()).toBeNull();
    expect(openRequestsOf(ACCOUNT)).toEqual([]);
  });
  it('passes a rejection through as the wallet said it', async () => {
    const r = setup();
    const out = send(r);
    await pass();
    r.w.asked[0].answer({ error: { code: 5000, message: 'User rejected.' } });
    await pass();
    expect(isDecline(out.error)).toBe(true);
    expect(openRequestsOf(ACCOUNT)).toEqual([]);
  });
  it('leaves reads alone', async () => {
    const r = setup();
    await r.connector.getProvider();
    expect(await r.provider.request({ method: 'eth_chainId' })).toBe('0x2105');
    expect(r.guard.shown()).toBeNull();
  });
});

describe('a sleeping wallet', () => {
  it('is asked without a warning, and the warning comes when it was open and still said nothing', async () => {
    const r = setup();
    r.w.pongs = false;
    send(r);
    await pass();
    expect(r.w.asked).toHaveLength(1);
    expect(r.guard.shown()?.step).toBe('sent');
    r.page(true);
    await pass(10_000);
    r.page(false);
    await pass(BACK_MS);
    expect(r.guard.shown()).toMatchObject({ step: 'silent', canTry: true });
    r.guard.choose('try');
    await pass();
    expect(r.w.asked).toHaveLength(1);
    expect(r.w.opened).toHaveLength(2);
  });
  it('gives a wallet that answered the ping the whole 20 seconds', async () => {
    const r = setup();
    send(r);
    await pass();
    r.page(true);
    await pass(5_000);
    r.page(false);
    await pass(BACK_MS + 1000);
    expect(r.guard.shown()?.step).toBe('sent');
    await pass(UNSEEN_MS);
    expect(r.guard.shown()?.step).toBe('unseen');
  });
});

describe('a dead session', () => {
  it('says so before anything is sent or opened, and connecting again ends the request', async () => {
    const r = setup();
    await r.connector.getProvider();
    r.walletEnds();
    const out = send(r);
    await pass();
    expect(r.guard.shown()).toMatchObject({ step: 'silent', canTry: false });
    expect([r.w.asked.length, r.w.opened.length, r.w.disconnects]).toEqual([0, 0, 0]);
    r.guard.choose('again');
    await pass();
    expect(r.w.connects).toBe(1);
    expect(stopKind(out.error)).toBe('reconnected');
    expect(r.guard.reconnects()).toBe(1);
  });
  it('keeps the page connected until then, but not after a reload', async () => {
    const r = setup();
    await r.connector.getProvider();
    r.walletEnds();
    r.connector.onDisconnect();
    expect(r.inner).not.toHaveBeenCalled();
    expect(await r.connector.getAccounts()).toEqual([ACCOUNT]);
    expect(await r.connector.getChainId()).toBe(8453);
    expect(await r.provider.request({ method: 'eth_chainId' })).toBe('0x2105');
    expect(await r.connector.isAuthorized()).toBe(false);
  });
  it('shows it again when the connect window is closed', async () => {
    const r = setup();
    await r.connector.getProvider();
    r.walletEnds();
    r.w.connectWorks = false;
    const out = send(r);
    await pass();
    r.guard.choose('again');
    await pass();
    expect(r.guard.shown()?.step).toBe('silent');
    r.guard.choose('stop');
    await pass();
    expect(stopKind(out.error)).toBe('stopped');
  });
  it('is found in what the relay kept while the page was away', async () => {
    const r = setup();
    await r.connector.getProvider();
    r.w.onRestart = r.walletEnds;
    r.page(true);
    await pass(30 * 60_000);
    r.page(false);
    await pass();
    expect(r.w.restarts).toBe(1);
    expect(r.w.opened).toEqual([]);
    send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('silent');
  });
  it('tries a fresh connection before saying the relay is dead', async () => {
    const r = setup();
    r.w.relayUp = false;
    r.w.onRestart = () => (r.w.relayUp = true);
    send(r);
    await pass(ACK_MS);
    expect(r.w.restarts).toBe(1);
    expect(r.w.asked).toHaveLength(1);
    const dead = setup();
    dead.w.relayUp = false;
    send(dead);
    await pass(ACK_MS * 2 + RESTART_MS);
    expect(dead.guard.shown()).toMatchObject({ step: 'silent', canTry: true });
    expect(dead.w.asked).toHaveLength(0);
  });
});

describe('no answer', () => {
  it('asks after 20 seconds, and opening the wallet again sends nothing new', async () => {
    const r = setup();
    send(r);
    await pass(UNSEEN_MS);
    expect(r.guard.shown()?.step).toBe('unseen');
    r.guard.choose('open');
    await pass();
    expect([r.w.opened.length, r.w.asked.length]).toEqual([2, 1]);
    await pass(UNSEEN_MS);
    expect(r.guard.shown()?.step).toBe('unseen');
  });
  it('is not a decline, inside the error viem wraps it in too', () => {
    const wrapped = Object.assign(new Error('x'), { shortMessage: 'An unknown RPC error occurred.', cause: new WalletStopError('stopped') });
    expect(stopKind(wrapped)).toBe('stopped');
    expect(isDecline(wrapped)).toBe(false);
  });
});

describe('one trade is never sent twice', () => {
  /** A request the person stopped waiting for. */
  const stopped = async () => {
    const r = setup();
    const first = send(r);
    await pass(UNSEEN_MS);
    r.guard.choose('stop');
    await pass();
    expect(stopKind(first.error)).toBe('stopped');
    return r;
  };
  it('asks about the old request first; once the wallet rejects it, the person confirms the new one again', async () => {
    const r = await stopped();
    const second = send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('earlier');
    r.w.asked[0].answer({ error: { code: 5000, message: 'User rejected.' } });
    await pass();
    expect(stopKind(second.error)).toBe('settled');
    expect(r.w.asked).toHaveLength(1);
    const third = send(r);
    await pass();
    r.w.asked[1].answer({ result: HASH });
    await pass();
    expect(third.value).toBe(HASH);
  });
  it.each([['a transaction', HASH, HASH], ['a one-signature batch', { id: '0x1' }, null]])('sends nothing when %s was signed late, and tells it', async (_, result, hash) => {
    const r = await stopped();
    const late: LateAnswer[] = [];
    r.guard.onLate((l) => late.push(l));
    const second = send(r);
    await pass();
    r.w.asked[0].answer({ result });
    await pass();
    expect(stopKind(second.error)).toBe('sent-earlier');
    expect(r.w.asked).toHaveLength(1);
    expect(late).toMatchObject([{ hash, account: ACCOUNT }]);
  });
  it('tells a late answer even when nothing new was asked for', async () => {
    const r = await stopped();
    r.w.asked[0].answer({ result: HASH });
    await pass();
    const late: LateAnswer[] = [];
    r.guard.onLate((l) => late.push(l));
    expect(late).toHaveLength(1);
  });
  it('checks "I rejected it" against the chain', async () => {
    const r = await stopped();
    const second = send(r);
    await pass();
    r.w.count = 8;
    r.guard.choose('declined');
    await pass();
    expect(r.guard.shown()?.step).toBe('maybe');
    r.guard.choose('went');
    await pass();
    expect(stopKind(second.error)).toBe('sent-earlier');
    kept.set('afterbook-open-requests', '[]');
    const honest = await stopped();
    send(honest);
    await pass();
    honest.guard.choose('declined');
    await pass();
    expect(honest.w.asked).toHaveLength(1);
    send(honest);
    await pass();
    expect(honest.w.asked).toHaveLength(2);
  });
  it('remembers it over a reload', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    const reloaded = setup();
    send(reloaded);
    await pass();
    expect(reloaded.guard.shown()?.step).toBe('earlier');
    expect(reloaded.w.asked).toHaveLength(0);
    const signed = setup();
    signed.w.count = 8;
    const out = send(signed);
    await pass();
    expect(signed.guard.shown()?.step).toBe('maybe');
    signed.guard.choose('went');
    await pass();
    expect(stopKind(out.error)).toBe('sent-earlier');
  });
  it('asks nothing extra for a signature that moves no money', async () => {
    const r = await stopped();
    send(r, { method: 'personal_sign', params: ['0x00', ACCOUNT] });
    await pass();
    expect(r.w.asked.map((a) => a.method)).toEqual(['eth_sendTransaction', 'personal_sign']);
  });
  it('asks for one thing at a time', async () => {
    const r = setup();
    send(r);
    send(r);
    await pass();
    expect(r.w.asked).toHaveLength(1);
    r.w.asked[0].answer({ result: HASH });
    await pass();
    expect(r.w.asked).toHaveLength(2);
  });
});

describe('found in the money review', () => {
  const stopNow = async (r: Rig) => {
    const out = send(r);
    await pass(UNSEEN_MS);
    r.guard.choose('stop');
    await pass();
    return out;
  };
  it('uses an answer that comes in while "Connect again" ends the old session', async () => {
    const r = setup();
    const out = send(r);
    await pass(UNSEEN_MS);
    r.w.onDisconnect = () => r.w.asked[0].answer({ result: HASH });
    r.guard.choose('again');
    await pass();
    expect(out.value).toBe(HASH);
  });
  it('tells the panel that asked, and stops the next one once, when the late signature came in between two taps', async () => {
    const r = setup();
    const first = await stopNow(r);
    const late: (string | null)[] = [];
    r.guard.whenAnswered(walletStopOf(first.error)!.requestId!, (l) => late.push(l.hash));
    r.w.asked[0].answer({ result: HASH });
    await pass();
    expect(late).toEqual([HASH]);
    const second = send(r);
    await pass();
    expect(stopKind(second.error)).toBe('sent-earlier');
    expect(r.w.asked).toHaveLength(1);
    send(r);
    await pass();
    expect(r.w.asked).toHaveLength(2);
  });
  it('sends nothing after a choice, and "Try anyway" sends at the next confirmation', async () => {
    const r = setup();
    r.w.relayUp = false;
    const out = send(r);
    await pass(ACK_MS * 2 + RESTART_MS);
    r.guard.choose('try');
    await pass();
    expect(stopKind(out.error)).toBe('settled');
    expect(r.w.asked).toHaveLength(0);
    send(r);
    await pass(ACK_MS * 2 + RESTART_MS);
    expect(r.w.asked).toHaveLength(1);
  });
  it('sends nothing for a page the person left, or after a long wait behind another request', async () => {
    const r = setup();
    r.w.relayUp = false;
    r.w.onRestart = () => { r.w.relayUp = true; r.w.path = '/simple/AAPLc'; };
    const left = send(r);
    await pass(ACK_MS);
    expect(stopKind(left.error)).toBe('left');
    const q = setup();
    send(q);
    const queued = send(q);
    await pass(60_000);
    q.w.asked[0].answer({ result: HASH });
    await pass();
    expect(stopKind(queued.error)).toBe('settled');
    expect(q.w.asked).toHaveLength(1);
  });
  it('never sends one account\u2019s trade into another account\u2019s session', async () => {
    const r = setup();
    await r.connector.getProvider();
    r.walletEnds();
    r.w.nextAccount = '0x3333333333333333333333333333333333333333';
    await r.provider.connect();
    for (const args of [TX, { method: 'personal_sign', params: ['0x00', ACCOUNT] }, { method: 'eth_signTypedData_v4', params: [ACCOUNT, '{}'] }]) {
      const out = send(r, args);
      await pass();
      expect(stopKind(out.error)).toBe('reconnected');
    }
    expect(r.w.asked).toHaveLength(0);
  });
  it('gets to the connect window even when ending the old session never finishes, and can be stopped', async () => {
    const r = setup();
    r.w.stuckDelete = true;
    const out = send(r);
    await pass(UNSEEN_MS);
    r.guard.choose('again');
    await pass();
    expect(r.guard.shown()?.step).toBe('connecting');
    await pass(ACK_MS * 2);
    expect(r.w.connects).toBe(1);
    expect(stopKind(out.error)).toBe('reconnected');
    const s = setup();
    kept.set('afterbook-open-requests', '[]');
    s.w.stuckDelete = true;
    const halted = send(s);
    await pass(UNSEEN_MS);
    s.guard.choose('again');
    await pass();
    s.guard.choose('stop');
    await pass();
    expect(stopKind(halted.error)).toBe('stopped');
  });
  it('knows the connected wallet when two entries share one provider', async () => {
    const r = setup();
    const other = { ...r.connector, uid: 'u2', getProvider: async () => r.provider, getAccounts: async () => [], getChainId: async () => 1, isAuthorized: async () => true, onDisconnect: vi.fn() };
    r.connection.uid = 'u2';
    r.guard.install(other as unknown as WcConnector);
    await other.getProvider();
    r.walletEnds();
    expect(await other.getChainId()).toBe(8453);
    expect(await other.getAccounts()).toEqual([ACCOUNT]);
    send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('silent');
  });
  it('opens the wallet for its own request only', async () => {
    const r = setup();
    r.w.accepts = false;
    send(r);
    await pass();
    const relay = r.provider.signer.client.core.relayer.events as unknown as EventEmitter;
    relay.emit('relayer_publish', { topic: 't1', tag: 1108, tvf: { correlationId: 5 } });
    await pass();
    expect(r.w.opened).toHaveLength(0);
    relay.emit('relayer_publish', { topic: 't1', tag: 1108, tvf: { correlationId: r.w.asked[0].id } });
    await pass();
    expect(r.w.opened).toHaveLength(1);
  });
  it('covers viem\u2019s second way to send, and closes no more old requests than went out', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now() - 1000, count: 7 });
    noteOpen({ id: 6, account: ACCOUNT, at: Date.now(), count: 7 });
    const r = setup();
    r.w.count = 8;
    const out = send(r, { ...TX, method: 'wallet_sendTransaction' });
    await pass();
    expect(r.guard.shown()?.step).toBe('maybe');
    r.guard.choose('went');
    await pass();
    expect(stopKind(out.error)).toBe('sent-earlier');
    expect(openRequestsOf(ACCOUNT).map((o) => o.id)).toEqual([6]);
  });
  it('finds an answer that came in before it was listening', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    const r = setup([{ id: 5, response: { result: HASH } }]);
    const late: LateAnswer[] = [];
    r.guard.onLate((l) => late.push(l));
    const out = send(r);
    await pass();
    expect(late).toMatchObject([{ hash: HASH }]);
    expect(stopKind(out.error)).toBe('sent-earlier');
  });
});

describe('found in the second money review', () => {
  const ask = async (r: Rig) => {
    const out = send(r);
    await pass(UNSEEN_MS);
    return out;
  };
  const listen = (r: Rig, e: unknown) => {
    const heard: (string | null)[] = [];
    r.guard.whenAnswered(walletStopOf(e)!.requestId!, (l) => heard.push(l.hash));
    return heard;
  };
  it('tells the panel when the person says the old request went through, and again with its hash', async () => {
    const r = setup();
    const first = await ask(r);
    r.guard.choose('again');
    await pass();
    expect(stopKind(first.error)).toBe('reconnected');
    const heard = listen(r, first.error);
    r.w.count = 8;
    const second = send(r);
    await pass();
    expect(heard).toEqual([]);
    expect(r.guard.shown()?.step).toBe('maybe');
    r.guard.choose('went');
    await pass();
    expect(stopKind(second.error)).toBe('sent-earlier');
    expect(heard).toEqual([null]);
    r.w.asked[0].answer({ result: HASH });
    await pass();
    expect(heard).toEqual([null, HASH]);
  });
  it('tells and stops the next one when it was signed after "I rejected it"', async () => {
    const r = setup();
    const first = await ask(r);
    r.guard.choose('stop');
    await pass();
    const heard = listen(r, first.error);
    send(r);
    await pass();
    r.guard.choose('declined');
    await pass();
    r.w.asked[0].answer({ result: HASH });
    await pass();
    expect(heard).toEqual([HASH]);
    const next = send(r);
    await pass();
    expect(stopKind(next.error)).toBe('sent-earlier');
    expect(r.w.asked).toHaveLength(1);
  });
  it('ends no session and opens no window after "Stop waiting" on the connecting sheet', async () => {
    const r = setup();
    await ask(r);
    let done = () => {};
    r.provider.signer.client.core.relayer.restartTransport = () => new Promise<void>((resolve) => (done = resolve));
    r.guard.choose('again');
    await pass();
    r.guard.choose('stop');
    await pass();
    send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('connecting');
    done();
    await pass();
    expect([r.w.disconnects, r.w.connects]).toEqual([0, 0]);
    expect(r.guard.shown()?.step).toBe('earlier');
  });
  it('takes the sheet away with the panel that asked, when nothing reached the wallet', async () => {
    const r = setup();
    let here = true;
    r.walletEnds();
    await r.connector.getProvider();
    askingFrom(() => here);
    const out = send(r);
    await pass(RESTART_MS + ACK_MS);
    expect(r.guard.shown()?.step).toBe('silent');
    r.guard.leave(); // still there: nothing changes
    expect(r.guard.shown()?.step).toBe('silent');
    here = false;
    r.guard.leave();
    await pass();
    expect(r.guard.shown()).toBeNull();
    expect(stopKind(out.error)).toBe('left');
    expect(r.w.asked).toHaveLength(0);
  });
  it('still follows a request the wallet has once its panel is gone, without the sheet', async () => {
    const r = setup();
    const out = send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('sent');
    r.w.path = '/';
    r.guard.leave();
    expect(r.guard.shown()).toBeNull();
    await pass(UNSEEN_MS + 1);
    expect(r.guard.shown()).toBeNull();
    expect(out.over).toBeUndefined();
    r.w.asked[0].answer({ result: HASH });
    await pass();
    expect(out.value).toBe(HASH);
    expect(openRequestsOf(ACCOUNT)).toEqual([]);
  });
  it('asks about a left request before a new one, which never waits behind it', async () => {
    const r = setup();
    const first = send(r);
    await pass();
    r.w.path = '/simple/AAPLc';
    r.guard.leave();
    const second = send(r);
    await pass();
    expect(stopKind(first.error)).toBe('stopped');
    expect(walletStopOf(first.error)?.requestId).toBe(r.w.asked[0].id);
    expect(r.w.asked).toHaveLength(1);
    expect(r.guard.shown()?.step).toBe('earlier');
    r.guard.dismiss();
    await pass();
    expect(stopKind(second.error)).toBe('stopped');
    expect(r.w.asked).toHaveLength(1);
    expect(openRequestsOf(ACCOUNT)).toHaveLength(1);
  });
  it('never gives up a left request before the library wrote it down, which it can take seconds to do', async () => {
    const r = setup();
    r.w.slowNote = () => {};
    const first = send(r);
    await pass();
    r.w.path = '/simple/AAPLc';
    r.guard.leave();
    const second = send(r);
    await pass(3_000);
    expect(first.over).toBeUndefined();
    expect(r.w.asked).toHaveLength(1);
    r.w.slowNote();
    await pass();
    expect(walletStopOf(first.error)?.requestId).toBe(r.w.asked[0].id);
    expect(openRequestsOf(ACCOUNT)).toHaveLength(1);
    expect(r.guard.shown()?.step).toBe('earlier');
    expect(second.over).toBeUndefined();
    expect(r.w.asked).toHaveLength(1);
  });
  it('names no request for a left signature, so its own panel tells how it ended', async () => {
    const r = setup();
    const first = send(r, { method: 'eth_signTypedData_v4', params: [ACCOUNT, '{}'] });
    await pass();
    r.w.path = '/';
    r.guard.leave();
    send(r);
    await pass();
    expect(stopKind(first.error)).toBe('stopped');
    expect(walletStopOf(first.error)?.requestId ?? null).toBeNull();
    expect(r.w.asked.map((a) => a.method)).toEqual(['eth_signTypedData_v4', 'eth_sendTransaction']);
  });
  it('sends nothing new while a left request is still not written down, however long that takes', async () => {
    const r = setup();
    r.w.slowNote = () => {};
    const first = send(r);
    await pass();
    r.w.path = '/simple/AAPLc';
    r.guard.leave();
    const second = send(r);
    await pass(UNSEEN_MS + 1);
    expect(first.over).toBeUndefined();
    expect(stopKind(second.error)).toBe('held');
    const third = send(r);
    await pass(1_000);
    expect(r.w.asked).toHaveLength(1);
    r.w.slowNote();
    await pass();
    expect(walletStopOf(first.error)?.requestId).toBe(r.w.asked[0].id);
    expect(openRequestsOf(ACCOUNT).map((o) => o.id)).toEqual([r.w.asked[0].id]);
    expect(r.guard.shown()?.step).toBe('earlier');
    expect(third.over).toBeUndefined();
    expect(r.w.asked).toHaveLength(1);
  });
  it('counts as left for good, also when the person comes back to the page', async () => {
    const r = setup();
    const first = send(r); // no panel behind it: only the address tells
    await pass(UNSEEN_MS + 1);
    expect(r.guard.shown()?.step).toBe('unseen');
    r.w.path = '/';
    r.guard.leave();
    r.w.path = '/simple/NVDAc';
    send(r);
    await pass();
    expect(stopKind(first.error)).toBe('stopped');
    expect(r.guard.shown()?.step).toBe('earlier');
    expect(r.w.asked).toHaveLength(1);
  });
  it('keeps its sheet while the panel is there, whatever the address says', async () => {
    const r = setup();
    await r.connector.getProvider();
    askingFrom(() => true);
    const out = send(r);
    await pass(UNSEEN_MS + 1);
    r.w.path = '/NVDAc'; // the stock already open, picked again on /markets
    r.guard.leave();
    expect(r.guard.shown()?.step).toBe('unseen');
    r.guard.choose('stop');
    await pass();
    expect(stopKind(out.error)).toBe('stopped');
  });
  it('sends nothing once the address changed, even with the panel still up while the next page loads', async () => {
    const r = setup();
    await r.connector.getProvider();
    r.w.relayUp = false;
    r.w.onRestart = () => { r.w.relayUp = true; r.w.path = '/'; };
    askingFrom(() => true);
    const out = send(r);
    await pass(ACK_MS);
    expect(stopKind(out.error)).toBe('settled');
    expect(r.w.asked).toHaveLength(0);
  });
  it('lets a request that already waits behind it go on when the first one\u2019s panel goes later', async () => {
    const r = setup();
    let here = true;
    await r.connector.getProvider();
    askingFrom(() => here);
    const first = send(r);
    await pass();
    askingFrom(() => true);
    send(r);
    await pass();
    expect(first.over).toBeUndefined();
    here = false;
    r.guard.leave();
    await pass();
    expect(stopKind(first.error)).toBe('stopped');
    expect(r.guard.shown()?.step).toBe('earlier');
    expect(r.w.asked).toHaveLength(1);
  });
  it('ends a waiting request too when the one ahead is left later and never written down', async () => {
    const r = setup();
    r.w.slowNote = () => {};
    let here = true;
    await r.connector.getProvider();
    askingFrom(() => here);
    const first = send(r);
    await pass();
    askingFrom(() => true);
    const second = send(r);
    await pass(5_000);
    here = false;
    r.guard.leave();
    await pass(UNSEEN_MS - 100);
    expect(second.over).toBeUndefined();
    await pass(200);
    expect(stopKind(second.error)).toBe('held');
    expect(first.over).toBeUndefined();
    expect(r.w.asked).toHaveLength(1);
  });
  it('puts the sheet away, and keeps the request, on a tap before the library wrote it down', async () => {
    const r = setup();
    r.w.slowNote = () => {};
    const out = send(r);
    await pass(UNSEEN_MS + 1);
    expect(r.guard.shown()?.step).toBe('unseen');
    r.guard.dismiss();
    await pass();
    expect(r.guard.shown()).toBeNull();
    expect(out.over).toBeUndefined();
    await pass(UNSEEN_MS + 1);
    expect(r.guard.shown()?.step).toBe('unseen');
    r.guard.choose('stop');
    await pass();
    expect(stopKind(out.error)).toBe('stopped');
  });
  it('opens the wallet for a panel still there when only the address changed', async () => {
    const r = setup();
    r.w.accepts = false;
    await r.connector.getProvider();
    askingFrom(() => true);
    send(r);
    await pass();
    r.w.path = '/NVDAc'; // the stock already open, picked again on /markets
    (r.provider.signer.client.core.relayer.events as unknown as EventEmitter).emit('relayer_publish', { topic: 't1', tag: 1108, tvf: { correlationId: r.w.asked[0].id } });
    await pass();
    expect(r.w.opened).toHaveLength(1);
  });
  it('doesn\u2019t open the wallet for a panel that is gone', async () => {
    const r = setup();
    r.w.accepts = false;
    let here = true;
    await r.connector.getProvider();
    askingFrom(() => here);
    send(r);
    await pass();
    here = false;
    r.guard.leave();
    (r.provider.signer.client.core.relayer.events as unknown as EventEmitter).emit('relayer_publish', { topic: 't1', tag: 1108, tvf: { correlationId: r.w.asked[0].id } });
    await pass();
    expect(r.w.opened).toEqual([]);
  });
  it('knows its panel however long the request takes to get here, and lets go of one that never comes', async () => {
    const r = setup();
    let here = true;
    await r.connector.getProvider();
    askingFrom(() => here);
    const slow = askWithPanel({ kind: 'tx', to: TX.params[0].to, data: '0x' }, async () => {
      await new Promise((go) => setTimeout(go, 9_000));
      return (r.provider as unknown as WcProvider).request({ ...TX, params: [{ ...TX.params[0], data: '0x12' }] });
    }).catch((e) => e);
    await pass(8_000);
    here = false;
    await pass(2_000);
    expect(stopKind(await slow)).toBe('left');
    expect(r.w.asked).toHaveLength(0);
    askingFrom(() => false);
    await askWithPanel(signs('hello'), () => Promise.reject(new Error('refused before the wallet'))).catch(() => {});
    expect(takeAsking({ method: 'personal_sign', params: [stringToHex('hello'), ACCOUNT] })).toBeNull();
  });
  it('knows whose the network question is that the library asks on the way to a trade', async () => {
    let here = true;
    const to = TX.params[0].to;
    askingFrom(() => here);
    askingForRun({ ruleId: 'r2', slot: 's2', usd: 5 } as never);
    let end = () => {};
    void askWithPanel({ kind: 'tx', to, data: '0xcc' }, () => new Promise<void>((done) => (end = done)));
    const network = takeAsking({ method: 'wallet_addEthereumChain' });
    expect(network?.here()).toBe(true);
    expect(network?.run).toBeUndefined();
    here = false;
    expect(network?.here()).toBe(false);
    expect(takeAsking({ method: 'eth_sendTransaction', params: [{ to, data: '0xcc80' }] })?.run).toMatchObject({ ruleId: 'r2' });
    const refused = { here: () => true };
    expect(takeAsking({ method: 'wallet_sendTransaction', params: [{ to, data: '0xcc80' }] }, refused)).toBe(refused);
    end();
  });
  it('matches what viem really sends: a message, typed data, an approval and a batch, each with its Builder Code', async () => {
    const got: { method: string; params?: unknown }[] = [];
    const client = createWalletClient({ account: ACCOUNT, chain: base, transport: custom({ request: async (a: { method: string; params?: unknown }) => {
      if (a.method === 'eth_chainId') return '0x2105';
      got.push(a);
      return HASH;
    } }) });
    const token = TX.params[0].to as `0x${string}`;
    const typed = { domain: { name: 'Withdrawal', version: '1', chainId: 8453, verifyingContract: token }, primaryType: 'W' as const, types: { W: [{ name: 'to', type: 'address' }, { name: 'n', type: 'uint256' }] }, message: { to: token, n: '5' } };
    const approve = { abi: erc20Abi, functionName: 'approve' as const, args: [token, BigInt(5)] as const };
    const call = { to: token, data: encodeFunctionData(approve) };
    const each: [Parameters<typeof askWithPanel>[0], () => Promise<unknown>][] = [
      [signs('hello'), () => client.signMessage({ message: 'hello' })],
      [signs({ raw: '0xABcd' }), () => client.signMessage({ message: { raw: '0xABcd' } })],
      [signsTyped(typed), () => client.signTypedData(typed as never)],
      [{ kind: 'tx', ...call }, () => client.writeContract({ address: token, ...approve, dataSuffix: BUILDER_CODE_SUFFIX })],
      [{ kind: 'calls', calls: [call] }, () => client.sendCalls({ calls: [call], forceAtomic: true })],
    ];
    for (const [about, ask] of each) {
      await ask();
      const sent = got.at(-1)!;
      askingFrom(() => false);
      void askWithPanel(about, () => new Promise<void>(() => {}));
      expect(takeAsking({ method: sent.method, params: sent.method === 'personal_sign' ? ['0x99', ACCOUNT] : [{ to: token, data: '0x99', calls: [{ to: token, data: '0x99' }] }] }), sent.method).toBeNull();
      expect(takeAsking(sent)?.here(), sent.method).toBe(false);
    }
  });
  it('keeps nothing for a wallet the guard never sees', async () => {
    carryOnlyWhen(() => false);
    askingFrom(() => false);
    void askWithPanel({ kind: 'switch' }, () => new Promise<void>(() => {}));
    carryOnlyWhen(() => true);
    expect(takeAsking({ method: 'wallet_switchEthereumChain' })).toBeNull();
  });
  it('finds the panel by what is asked for, never by the order', async () => {
    const never = () => new Promise<void>(() => {});
    const run = { ruleId: 'r1', slot: 's1', usd: 20 };
    const to = TX.params[0].to;
    askingFrom(() => true);
    askingForRun(run as never);
    void askWithPanel({ kind: 'tx', to, data: '0xaa' }, never);
    askingFrom(() => false);
    void askWithPanel({ kind: 'switch' }, never);
    expect(takeAsking({ method: 'eth_sendTransaction', params: [{ to, data: '0xbb' }] })).toBeNull();
    expect(takeAsking({ method: 'eth_signTypedData_v4', params: [ACCOUNT, '{}'] })).toBeNull();
    expect(takeAsking({ method: 'eth_sendTransaction', params: [{ to: to.toUpperCase().replace('0X', '0x'), data: '0xAA8021' }] })?.run).toEqual(run);
    expect(takeAsking({ method: 'wallet_switchEthereumChain' })?.here()).toBe(false);
    expect(takeAsking({ method: 'eth_sendTransaction', params: [{ to, data: '0xaa8021' }] })).toBeNull();
  });
  it('closes on a tap beside it, and only puts away the one just sent', async () => {
    const r = setup();
    const out = send(r);
    await pass();
    r.guard.dismiss();
    expect(r.guard.shown()).toBeNull();
    await pass(UNSEEN_MS + 1);
    expect(r.guard.shown()?.step).toBe('unseen');
    expect(out.over).toBeUndefined();
    r.guard.dismiss();
    await pass();
    expect(r.guard.shown()).toBeNull();
    expect(stopKind(out.error)).toBe('stopped');
    expect(openRequestsOf(ACCOUNT)).toHaveLength(1);
  });
  it('sends nothing when the panel went away without the page changing', async () => {
    const r = setup();
    let here = true;
    r.w.relayUp = false;
    r.w.onRestart = () => { r.w.relayUp = true; here = false; };
    await r.connector.getProvider();
    askingFrom(() => here);
    const out = send(r);
    await pass(ACK_MS);
    expect(stopKind(out.error)).toBe('left');
    expect(r.w.asked).toHaveLength(0);
  });
  it('is connected again even when the library gave up on the old request meanwhile', async () => {
    const r = setup();
    const out = await ask(r);
    r.w.onDisconnect = () => r.w.asked[0].fail(new Error('Failed to publish payload'));
    r.guard.choose('again');
    await pass();
    expect(stopKind(out.error)).toBe('reconnected');
  });
  it('keeps track of a request whose session the wallet ended', async () => {
    const r = setup();
    const out = await ask(r);
    r.w.asked[0].fail(Object.assign(new Error('User disconnected.'), { code: 6000 }));
    await pass();
    expect(stopKind(out.error)).toBe('expired');
    const heard = listen(r, out.error);
    r.w.count = 8;
    send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('maybe');
    r.guard.choose('went');
    await pass();
    expect(heard).toEqual([null]);
  });
  it('renews the relay on the way back from approving the new connection', async () => {
    const r = setup();
    await ask(r);
    let approve = () => {};
    r.provider.connect = () => new Promise<void>((resolve) => (approve = resolve));
    r.guard.choose('again');
    await pass();
    const before = r.w.restarts;
    r.page(true);
    await pass(5000);
    r.page(false);
    await pass();
    expect(r.w.restarts).toBe(before + 1);
    approve();
    await pass();
  });
});

describe('found in the code review', () => {
  it('takes another transaction of the account for nothing but that, and still wants the old request settled', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    const r = setup();
    const heard: unknown[] = [];
    r.guard.whenAnswered(5, (l) => heard.push(l));
    r.w.count = 8; // a transfer made in the wallet
    const out = send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('maybe');
    r.guard.choose('other');
    await pass();
    expect(r.guard.shown()?.step).toBe('earlier');
    r.guard.choose('declined');
    await pass();
    expect(stopKind(out.error)).toBe('settled');
    expect([heard, r.w.asked, openRequestsOf(ACCOUNT)]).toEqual([[], [], []]);
  });
  it('is confirmed again when the question is settled elsewhere (another tab, a late rejection)', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    const r = setup();
    r.w.count = 8;
    const out = send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('maybe');
    (r.provider.signer.client.core.history.events as unknown as EventEmitter).emit('history_updated', { id: 5, response: { error: { code: 5000, message: 'User rejected' } } });
    await pass();
    expect(stopKind(out.error)).toBe('settled');
    expect(r.w.asked).toHaveLength(0);
  });
  it('believes the wallet over "I rejected it" when it was signed while the chain was being read', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    let slow = Promise.resolve();
    const r = setup([], () => slow);
    const out = send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('earlier');
    let read = () => {};
    slow = new Promise((resolve) => (read = resolve));
    r.guard.choose('declined');
    await pass();
    (r.provider.signer.client.core.history.events as unknown as EventEmitter).emit('history_updated', { id: 5, response: { result: HASH } });
    read();
    await pass();
    expect(stopKind(out.error)).toBe('sent-earlier');
    expect(r.w.asked).toHaveLength(0);
  });
  it('takes every card off when an earlier one went through', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7, went: true });
    const r = setup();
    const before = r.guard.reconnects();
    const out = send(r);
    await pass();
    expect(stopKind(out.error)).toBe('sent-earlier');
    expect(r.guard.reconnects()).toBe(before + 1);
  });
  it('remembers an open request when the browser refuses to save it', () => {
    vi.stubGlobal('localStorage', { getItem: () => '[]', setItem: () => { throw new Error('QuotaExceededError'); } });
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    expect(openRequestsOf(ACCOUNT)).toHaveLength(1);
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
    noteOpen({ id: 6, account: ACCOUNT, at: Date.now(), count: 7 });
    expect(JSON.parse(kept.get('afterbook-open-requests')!)).toHaveLength(2);
  });
  it('changes nothing when the person stops at that question', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    const r = setup();
    r.w.count = 8;
    const out = send(r);
    await pass();
    r.guard.choose('stop');
    await pass();
    expect(stopKind(out.error)).toBe('stopped');
    expect(openRequestsOf(ACCOUNT)).toMatchObject([{ id: 5, count: 7 }]);
  });
  it('isn\u2019t misled by a node that hasn\u2019t counted the approval just sent', async () => {
    const r = setup();
    send(r);
    await pass();
    r.w.asked[0].answer({ result: HASH });
    await pass();
    send(r); // the swap, with the count still read as 7
    await pass(UNSEEN_MS);
    expect(openRequestsOf(ACCOUNT)).toMatchObject([{ count: 8 }]);
    r.guard.choose('stop');
    await pass();
    r.w.count = 8;
    send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('earlier');
  });
  it.each(['stop', 'again', null] as const)('hands over a signed transaction the library hasn\u2019t passed on yet (%s)', async (choice) => {
    const r = setup();
    r.w.accepts = false;
    const out = send(r);
    await pass(UNSEEN_MS);
    // The wallet's answer is written down, but the library still waits for the relay to confirm the request.
    (r.provider.signer.client.core.history.events as unknown as EventEmitter).emit('history_updated', { id: r.w.asked[0].id, response: { result: HASH } });
    if (choice) r.guard.choose(choice);
    await pass(ACK_MS);
    expect(out).toEqual({ value: HASH, over: true });
    expect(r.guard.shown()).toBeNull();
  });
});

describe('found in the third code review', () => {
  const answered = (r: Rig, id: number) => (r.provider.signer.client.core.history.events as unknown as EventEmitter).emit('history_updated', { id, response: { result: HASH } });
  it.each([['"I rejected it"', 'declined', true], ['"It went through"', 'went', false]] as const)('knows a request answered with %s after a reload', async (_, word, stops) => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    const before = setup();
    if (word === 'went') before.w.count = 8;
    send(before);
    await pass();
    before.guard.choose(word);
    await pass();
    const r = setup();
    r.w.count = 8;
    const late: LateAnswer[] = [];
    r.guard.onLate((l) => late.push(l));
    await pass();
    answered(r, 5);
    expect(late).toMatchObject([{ hash: HASH, account: ACCOUNT }]);
    const out = send(r);
    await pass();
    expect(stopKind(out.error)).toBe(stops ? 'sent-earlier' : undefined);
    expect(r.w.asked).toHaveLength(stops ? 0 : 1);
  });
  it('asks about the earlier request even when the chain doesn\u2019t answer', async () => {
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 7 });
    const r = setup([], () => new Promise(() => {}));
    send(r);
    await pass(ACK_MS);
    expect(r.guard.shown()?.step).toBe('earlier');
    r.guard.choose('declined');
    await pass(2 * ACK_MS);
    expect(r.guard.shown()?.step).toBe('earlier');
    expect(r.w.asked).toHaveLength(0);
  });
  it('doesn\u2019t ask to add the network after the switch was stopped, but does when asked anew', async () => {
    const r = setup();
    r.sessions.set('t1', { ...r.sessions.get('t1')!, namespaces: { eip155: { accounts: [`eip155:1:${ACCOUNT}`] } } });
    const add = { method: 'wallet_addEthereumChain', params: [{ chainId: '0x2105' }] };
    const provider = r.provider;
    let error: unknown;
    await r.connector.getProvider();
    // As wagmi does.
    provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x2105' }] }).catch(() => provider.request(add)).catch((e) => (error = e));
    await pass(UNSEEN_MS);
    r.guard.choose('stop');
    await pass();
    expect(stopKind(error)).toBe('stopped');
    expect(r.w.asked.map((a) => a.method)).toEqual(['wallet_switchEthereumChain']);
    send(r, add);
    await pass();
    expect(r.w.asked).toHaveLength(2);
  });
  it('doesn\u2019t take a message that names no request for the transaction', async () => {
    const r = setup();
    r.w.accepts = false;
    send(r);
    await pass();
    const relay = r.provider.signer.client.core.relayer.events as unknown as EventEmitter;
    relay.emit('relayer_publish', { topic: 't1', tag: 1108 });
    await pass();
    expect(r.w.opened).toHaveLength(0);
  });
  it('keeps what the panel said when viem asks the same another way after a refusal', async () => {
    const r = setup();
    await r.connector.getProvider();
    let here = true;
    askingFrom(() => here);
    askingUnlisted();
    r.provider.request(TX).catch(() => r.provider.request({ ...TX, method: 'wallet_sendTransaction' })).catch(() => {});
    await pass();
    r.w.asked[0].answer({ error: { code: 4200, message: 'Method not supported' } });
    await pass();
    expect(r.w.asked.map((a) => a.method)).toEqual(['eth_sendTransaction', 'wallet_sendTransaction']);
    expect(openRequestsOf(ACCOUNT)).toMatchObject([{ unlisted: true }]);
    const gone = setup();
    kept.set('afterbook-open-requests', '[]');
    await gone.connector.getProvider();
    here = true;
    askingFrom(() => here);
    gone.provider.request(TX).catch(() => { here = false; return gone.provider.request({ ...TX, method: 'wallet_sendTransaction' }); }).catch(() => {});
    await pass();
    gone.w.asked[0].answer({ error: { code: 4200, message: 'Method not supported' } });
    await pass();
    expect(gone.w.asked).toHaveLength(1);
  });
  it('doesn\u2019t let a dropped transaction hide the next one', async () => {
    const r = setup();
    send(r);
    await pass();
    r.w.asked[0].answer({ result: HASH }); // signed, then never mined
    await pass(61_000);
    send(r);
    await pass(UNSEEN_MS);
    r.guard.choose('stop');
    await pass();
    r.w.count = 8;
    send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('maybe');
  });
  it('shows nothing when the library passes on a network change the wallet made', async () => {
    const r = setup();
    r.w.relayUp = false;
    await r.connector.getProvider();
    void r.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '2105' }] }).catch(() => {});
    await pass(ACK_MS * 3);
    expect(r.guard.shown()).toBeNull();
  });
  it('takes its warning back when the wallet\u2019s answer to the ping arrives after the person is back', async () => {
    for (const at of [2_000, BACK_MS + 1_000]) {
      const r = setup();
      kept.set('afterbook-open-requests', '[]');
      let pong = () => {};
      r.provider.signer.client.ping = async () => {
        (r.provider.signer.client.core.relayer.events as unknown as EventEmitter).emit('relayer_publish', { topic: 't1', tag: 1114 });
        return new Promise<void>((resolve) => (pong = resolve));
      };
      send(r);
      await pass();
      r.page(true);
      await pass(10_000);
      r.page(false);
      await pass(at);
      expect(r.guard.shown()?.step).toBe(at > BACK_MS ? 'silent' : 'sent');
      pong();
      await pass();
      expect(r.guard.shown()?.step).toBe('sent');
      await pass(UNSEEN_MS - 1_000);
      expect(r.guard.shown()?.step).toBe('sent');
      await pass(1_000);
      expect(r.guard.shown()?.step).toBe('unseen');
      expect(r.w.asked).toHaveLength(1);
    }
  });
  it('counts from the chain for every open request after "That was something else"', async () => {
    const r = setup();
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: 5 });
    noteOpen({ id: 6, account: ACCOUNT, at: Date.now(), count: 6 });
    send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('maybe');
    r.guard.choose('other');
    await pass();
    expect(openRequestsOf(ACCOUNT).map((o) => o.count)).toEqual([7, 7]);
  });
  it('hands a rule\u2019s buy signed after a reload to its run, and only when nobody else writes it down', async () => {
    const run = { ruleId: 'rule_1', slot: '2026-12-30', usd: 100 };
    const r = setup();
    await r.connector.getProvider();
    askingFrom(() => true);
    askingForRun(run);
    r.provider.request(TX).catch(() => {});
    await pass();
    expect(openRequestsOf(ACCOUNT)).toMatchObject([{ run }]);
    const id = r.w.asked[0].id;
    const again = setup(); // the page was loaded anew: the open request is all that is left
    await again.connector.getProvider();
    answered(again, id);
    expect(again.runs).toMatchObject([{ run, hash: HASH }]);
    noteOpen({ id: 6, account: ACCOUNT, at: Date.now(), count: null, run });
    const told: LateAnswer[] = [];
    again.guard.whenAnswered(6, (late) => told.push(late));
    answered(again, 6);
    expect([told.length, again.runs.length]).toEqual([1, 1]);
  });
  it('takes "It went through" when the chain can\u2019t tell', async () => {
    const run = { ruleId: 'rule_1', slot: '2026-12-30', usd: 100 };
    const r = setup();
    noteOpen({ id: 5, account: ACCOUNT, at: Date.now(), count: null, run });
    const out = send(r);
    await pass();
    expect(r.guard.shown()?.step).toBe('earlier');
    r.guard.choose('went');
    await pass();
    expect(stopKind(out.error)).toBe('sent-earlier');
    expect(r.w.asked).toHaveLength(0);
    expect(r.runs).toMatchObject([{ run, hash: null }]);
    expect(openRequestsOf(ACCOUNT)).toEqual([]);
  });
  it('never takes a batch\u2019s own id for a transaction', async () => {
    const r = setup();
    const heard: LateAnswer[] = [];
    r.guard.onLate((late) => heard.push(late));
    send(r, { method: 'wallet_sendCalls', params: [{ from: ACCOUNT }] });
    await pass(UNSEEN_MS);
    r.guard.choose('stop');
    await pass();
    answered(r, r.w.asked[0].id);
    expect(heard).toMatchObject([{ batch: true, hash: null }]);
  });
  it('sends for an account the wallet switched to by itself, but not for one it never named', async () => {
    const B = '0x3333333333333333333333333333333333333333';
    const from = (account: string) => ({ ...TX, params: [{ from: account }] });
    const r = setup();
    const refused = send(r, from(B));
    await pass();
    expect(stopKind(refused.error)).toBe('reconnected');
    r.announces(B);
    send(r, from(B));
    await pass();
    expect(r.w.asked).toHaveLength(1);
  });
  it('keeps that a meme bought with USDC is never listed', async () => {
    const r = setup();
    await r.connector.getProvider();
    askingFrom(() => true);
    askingUnlisted();
    void r.provider.request(TX);
    await pass();
    expect(openRequestsOf(ACCOUNT)).toMatchObject([{ unlisted: true }]);
    r.w.asked[0].answer({ result: HASH });
    await pass();
    send(r);
    await pass();
    expect(openRequestsOf(ACCOUNT)[0]).not.toHaveProperty('unlisted');
  });
});

describe('the link to the wallet', () => {
  const s = { topic: 't', expiry: 0, peer: { metadata: { redirect: { universal: 'https://rabby.io/app/' } } } };
  it('uses the wallet picked in the connect window, else the wallet’s own on a phone', () => {
    expect(walletLink(s, 5, false, '{"href":"rabby://x"}')).toBe('rabby://x/wc?requestId=5&sessionTopic=t');
    expect(walletLink(s, 5, true, null)).toBe('https://rabby.io/app/wc?requestId=5&sessionTopic=t');
    expect(walletLink(s, 5, false, null)).toBeNull();
  });
  it('never opens a script', () => {
    for (const href of ['javascript://%0aalert(1)', 'data://x', 'nonsense']) expect(walletLink(s, 5, false, JSON.stringify({ href }))).toBeNull();
  });
});
