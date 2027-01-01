import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWalletAsk, FORGET_MS, LONG_AWAY_MS, NO_ANSWER_MS, OPEN_MS, walletLink, type WcProvider } from '../lib/wallet/walletAsk';
import { ifDeclinedLate, ifSignedLate, walletStopOf } from '../lib/wallet/walletStop';

const HASH = `0x${'ab'.repeat(32)}`;
const approve = (amount: string) => `0x095ea7b3${'11'.repeat(32)}${amount.padStart(64, '0')}`;

function events() {
  const on = new Map<string, ((v: unknown) => void)[]>();
  return { on: (e: string, fn: (v: unknown) => void) => void on.set(e, [...(on.get(e) ?? []), fn]), emit: (e: string, v?: unknown) => on.get(e)?.forEach((fn) => fn(v)) };
}
function setup({ onPhone = true, native = 'rabby://' as string | undefined } = {}) {
  const relay = events();
  const history = events();
  const slow = { on: false, writes: [] as (() => void)[] };
  const sent: { id: number; method: string; settle: (r: { value?: unknown; error?: unknown }) => void }[] = [];
  let id = 0;
  const session = { topic: 't', peer: { metadata: { name: 'Rabby Mobile', redirect: { native } } }, sessionConfig: {} as { disableDeepLink?: boolean }, namespaces: { eip155: { accounts: ['eip155:8453:0x1'] } } };
  const restart = vi.fn(async () => {});
  const client = {
    request: async () => {},
    session: { keys: ['t'] as string[], get: () => session, update: async (_: string, next: Partial<typeof session>) => void Object.assign(session, next) },
    core: { relayer: { events: relay, connected: true, connecting: false, restartTransport: restart, reconnectInProgress: true }, history: { events: history } },
  };
  const provider = {
    session,
    accounts: ['0x1'],
    signer: { client, session: session as unknown },
    request: ({ method, params }: { method: string; params?: unknown }) =>
      new Promise((resolve, reject) => {
        const mine = ++id;
        const write = () => history.emit('history_created', { id: mine, request: { method: 'wc_sessionRequest', params: { request: { method, params } } } });
        sent.push({ id: mine, method, settle: (r) => ('error' in r ? reject(r.error) : resolve(r.value)) });
        if (slow.on) slow.writes.push(write);
        else write();
      }),
  };
  let hidden = false;
  let change = () => {};
  const opened: string[] = [];
  const asks = createWalletAsk({ onPhone, hidden: () => hidden, onChange: (fn) => void (change = fn), open: (url) => void opened.push(url) });
  asks.follow(provider as unknown as WcProvider);
  const request = (method: string, params?: unknown) => (provider as unknown as WcProvider).request({ method, params });
  return {
    asks, slow, session, provider, sent, opened, restart, client, relay, history, request,
    trade: (data = '0xe21fd0e9') => request('eth_sendTransaction', [{ data }]),
    taken: (n: number) => relay.emit('relayer_publish', { tag: 1108, tvf: { correlationId: n } }),
    away: (ms: number) => {
      hidden = true;
      change();
      vi.advanceTimersByTime(ms);
      hidden = false;
      change();
    },
    hide: (h: boolean) => void (hidden = h),
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('what a WalletConnect wallet is asked to sign', () => {
  it('opens the wallet once, even when the relay never confirms', async () => {
    const s = setup();
    void s.trade();
    await flush();
    expect(s.opened).toEqual([]);
    await vi.advanceTimersByTimeAsync(OPEN_MS);
    expect(s.opened).toEqual(['rabby://wc?requestId=1&sessionTopic=t']);
    s.taken(1);
    expect(s.opened).toHaveLength(1);
  });
  it('opens it at once when the relay has the request, for the second signature too', async () => {
    const s = setup();
    const first = s.trade(approve('5'));
    await flush();
    s.taken(1);
    expect(s.opened).toHaveLength(1);
    s.sent[0].settle({ value: HASH });
    expect(await first).toBe(HASH);
    void s.trade();
    await flush();
    s.taken(2);
    expect(s.opened).toHaveLength(2);
  });
  it('names the wallet and what it is asked for', async () => {
    const s = setup();
    void s.trade(approve('5'));
    expect(s.asks.shown()).toMatchObject({ kind: 'approve', wallet: 'Rabby', canOpen: true });
    void s.trade(approve('0'));
    expect(s.asks.shown()).toMatchObject({ kind: 'revoke' });
    void s.trade();
    expect(s.asks.shown()).toMatchObject({ kind: 'trade' });
    void s.request('personal_sign', ['0x', '0x']);
    expect(s.asks.shown()).toMatchObject({ kind: 'other' });
  });
  it('opens nothing for a quiet question, and leaves it alone', async () => {
    const s = setup();
    void s.request('wallet_getCapabilities');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(s.opened).toEqual([]);
    expect(s.asks.shown()).toBeNull();
    await (s.client.request as (a: { topic: string }) => Promise<void>)({ topic: 't' });
    expect(s.client.session.get().sessionConfig.disableDeepLink).toBe(true);
  });
  it('has nothing to open on a computer', async () => {
    const s = setup({ onPhone: false });
    void s.trade();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(s.asks.shown()).toMatchObject({ canOpen: false });
    expect(s.opened).toEqual([]);
  });
  it('lets the wallet say no', async () => {
    const s = setup();
    const p = s.trade().catch((e) => e);
    await flush();
    s.history.emit('history_updated', { id: 1, response: { error: { code: 5000 } } });
    const no = { code: 5000, message: 'User rejected.' };
    s.sent[0].settle({ error: no });
    expect(await p).toBe(no);
    expect(s.asks.shown()).toBeNull();
  });
  it('Cancel ends the wait, renews a connection that took nothing, and still tells a late signature', async () => {
    const s = setup();
    const p = s.trade().catch((e) => e);
    await flush();
    s.asks.shown()!.cancel();
    const e = await p;
    expect(walletStopOf(e)).toMatchObject({ kind: 'stopped', asked: 'trade' });
    expect(s.restart).toHaveBeenCalledTimes(1);
    expect(s.asks.shown()).toBeNull();
    await vi.advanceTimersByTimeAsync(OPEN_MS);
    expect(s.opened).toEqual([]); // cancelled before it opened: it stays closed
    const late = vi.fn();
    ifSignedLate(e, late);
    s.history.emit('history_updated', { id: 1, response: { result: HASH } });
    await flush();
    expect(late).toHaveBeenCalledWith(HASH);
  });
  it('doesn’t touch a connection that took the request, and says nothing late about a signature that moves nothing', async () => {
    const s = setup();
    const p = s.request('personal_sign', ['0x', '0x']).catch((e) => e);
    await flush();
    s.taken(1);
    s.asks.shown()!.cancel();
    expect(walletStopOf(await p)?.late).toBeNull();
    expect(s.restart).not.toHaveBeenCalled();
  });
  it('a cancelled request never stands in the way of the next one', async () => {
    const s = setup();
    const first = s.trade().catch((e) => e);
    await flush();
    s.asks.shown()!.cancel();
    await first;
    const second = s.trade();
    await flush();
    s.history.emit('history_updated', { id: 2, response: { result: HASH } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await second).toBe(HASH);
  });
  it('says the wallet may still sign what the library gave up on', async () => {
    const s = setup();
    const p = s.trade().catch((e) => e);
    await flush();
    s.sent[0].settle({ error: new Error('Request expired. Please try again.') });
    expect(walletStopOf(await p)?.kind).toBe('expired');
  });
  it('keeps waiting when only the relay’s confirmation is missing', async () => {
    const s = setup();
    const p = s.trade().catch((e) => e);
    await flush();
    s.sent[0].settle({ error: new Error('Failed to publish payload, please try again. id:1 tag:1108') });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.asks.shown()).not.toBeNull();
    s.history.emit('history_updated', { id: 1, response: { result: HASH } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await p).toBe(HASH);
  });
  it('never takes a new request for one cancelled before it was written down', async () => {
    const s = setup();
    s.slow.on = true;
    const first = s.trade().catch((e) => e);
    await flush();
    s.asks.shown()!.cancel();
    const late = vi.fn();
    ifSignedLate(await first, late);
    await flush(); // the renewal Cancel started
    const second = s.trade();
    await flush();
    s.slow.writes[1](); // the second is written down first
    await vi.advanceTimersByTimeAsync(OPEN_MS);
    expect(s.opened).toEqual(['rabby://wc?requestId=2&sessionTopic=t']);
    s.slow.writes[0]();
    await vi.advanceTimersByTimeAsync(OPEN_MS);
    expect(s.opened).toHaveLength(1);
    s.history.emit('history_updated', { id: 2, response: { result: HASH } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await second).toBe(HASH);
    expect(late).not.toHaveBeenCalled();
  });
  it('can’t be opened by a tap before the request is written down, and opens by itself after a renewal', async () => {
    const s = setup();
    let done = () => {};
    s.restart.mockImplementation(() => new Promise<void>((r) => (done = r)));
    s.away(LONG_AWAY_MS);
    void s.trade();
    await flush();
    expect(s.asks.shown()).toMatchObject({ canOpen: false });
    done();
    await flush();
    expect(s.asks.shown()).toMatchObject({ canOpen: true });
    await vi.advanceTimersByTimeAsync(OPEN_MS);
    expect(s.opened).toEqual(['rabby://wc?requestId=1&sessionTopic=t']);
  });
  it('tells when a cancelled request is declined in the wallet after all', async () => {
    const s = setup();
    const p = s.trade().catch((e) => e);
    await flush();
    s.asks.shown()!.cancel();
    const error = await p;
    const [signed, declined] = [vi.fn(), vi.fn()];
    ifSignedLate(error, signed);
    ifDeclinedLate(error, declined);
    await flush();
    expect(declined).not.toHaveBeenCalled();
    s.history.emit('history_updated', { id: 1, response: { error: { code: 4001, message: 'User rejected' } } });
    await flush();
    expect(declined).toHaveBeenCalledTimes(1);
    expect(signed).not.toHaveBeenCalled();
  });
  it('listens again for a cancelled request too: it can have been signed', async () => {
    const s = setup();
    const p = s.trade().catch((e) => e);
    await flush();
    s.taken(1);
    s.asks.shown()!.cancel();
    await p;
    s.away(10_000);
    await vi.advanceTimersByTimeAsync(NO_ANSWER_MS);
    expect(s.restart).toHaveBeenCalledTimes(1);
  });
  it('sends nothing for a panel that closed before its request got here, until it is back', async () => {
    const s = setup();
    const panel = {};
    s.asks.claim(panel);
    s.asks.hide(panel);
    expect(walletStopOf(await s.trade().catch((e) => e))?.kind).toBe('unsent');
    expect(s.sent).toHaveLength(0);
    s.asks.claim(panel);
    void s.trade();
    await flush();
    expect(s.sent).toHaveLength(1);
  });
  it('knows a closed panel’s late request by what is in it, also when the next panel has asked since', async () => {
    const s = setup();
    const [gone, next] = [{}, {}];
    const swap = (data: string) => s.request('eth_sendTransaction', [{ to: '0xaa', data }]);
    s.asks.claim(gone, 'other', { kind: 'tx', to: '0xAA', data: '0xE21FD0E9aa' });
    s.asks.hide(gone);
    s.asks.claim(next, 'other', { kind: 'tx', to: '0xAA', data: '0xe21fd0e9bb' });
    const late = swap('0xe21fd0e9aa01').catch((e) => e);
    void swap('0xe21fd0e9bb01');
    await flush();
    expect(walletStopOf(await late)?.kind).toBe('unsent');
    expect(s.sent).toHaveLength(1);
    s.asks.hide(gone);
    expect(s.asks.shown()).not.toBeNull(); // the one on screen is the next panel's own
    s.asks.hide(next);
    expect(s.asks.shown()).toBeNull();
  });
  it('tells an approval from a batch that has the same approval in it, both ways', async () => {
    const approval = { to: '0xaa', data: approve('5') };
    const batch = [approval, { to: '0xbb', data: '0xe21fd0e9' }];
    for (const batchLeft of [true, false]) {
      const s = setup();
      const [one, many] = [{}, {}];
      const claimOne = () => s.asks.claim(one, 'other', { kind: 'tx', ...approval });
      const claimMany = () => s.asks.claim(many, 'other', { kind: 'batch', calls: batch });
      if (batchLeft) (claimMany(), claimOne());
      else (claimOne(), claimMany());
      s.asks.hide(batchLeft ? many : one);
      const a = s.request('eth_sendTransaction', [approval]).catch((e) => e);
      const b = s.request('wallet_sendCalls', [{ calls: batch }]).catch((e) => e);
      await flush();
      expect(s.sent.map((r) => r.method)).toEqual([batchLeft ? 'eth_sendTransaction' : 'wallet_sendCalls']);
      expect(walletStopOf(await (batchLeft ? b : a))?.kind).toBe('unsent');
    }
  });
  it('tells two withdrawals apart by their nonce, and keeps an open panel’s own request after another asked', async () => {
    const s = setup();
    const [first, second] = [{}, {}];
    s.asks.claim(first, 'other', { kind: 'typed', has: '0x01' });
    s.asks.claim(second, 'other', { kind: 'typed', has: '0x02' });
    void s.request('eth_signTypedData_v4', ['0x1', JSON.stringify({ message: { nonce: '0x01' } })]);
    await flush();
    s.asks.hide(second);
    expect(s.sent).toHaveLength(1);
    expect(s.asks.shown()).not.toBeNull(); // asked by the first, which is still open
    s.asks.hide(first);
    expect(s.asks.shown()).toBeNull();
  });
  it('forgets a left panel’s request after a while, as a cancelled one', async () => {
    const s = setup();
    const panel = {};
    s.asks.claim(panel);
    void s.trade();
    await flush();
    s.asks.hide(panel);
    await vi.advanceTimersByTimeAsync(FORGET_MS + 1);
    s.away(1_000);
    await vi.advanceTimersByTimeAsync(NO_ANSWER_MS);
    expect(s.restart).not.toHaveBeenCalled(); // nothing is listened for any more
  });
  it('asks for the next panel after an earlier one closed, with the network switch wagmi sends before every request', async () => {
    const s = setup();
    const [swap, basket] = [{}, {}];
    s.asks.claim(swap);
    s.asks.claim(swap, 'switch');
    s.asks.hide(swap);
    s.asks.claim(basket);
    const quiet = s.request('wallet_switchEthereumChain', [{ chainId: '0x2105' }]);
    await flush();
    s.sent[0].settle({ value: null });
    await expect(quiet).resolves.toBeNull();
    void s.trade();
    await flush();
    expect(s.sent.map((r) => r.method)).toEqual(['wallet_switchEthereumChain', 'eth_sendTransaction']);
  });
  it('says the connection has ended when the library dropped the session, and has the site disconnect', async () => {
    const s = setup();
    const dead = vi.fn();
    s.asks.follow(s.provider as unknown as WcProvider, dead);
    s.client.session.keys = [];
    expect(walletStopOf(await s.trade().catch((e) => e))?.kind).toBe('lost');
    await vi.advanceTimersByTimeAsync(0);
    expect(dead).toHaveBeenCalledTimes(1);
    expect(s.provider.signer.session).toBeUndefined();
    expect(s.sent).toHaveLength(0);
    expect(s.asks.shown()).toBeNull();
  });
  it('renews also when the relay never confirmed the request', async () => {
    const s = setup();
    void s.trade();
    await flush();
    s.away(10_000);
    await vi.advanceTimersByTimeAsync(NO_ANSWER_MS);
    expect(s.restart).toHaveBeenCalledTimes(1);
  });
  it('says nothing was sent when it was cancelled before the wallet was asked', async () => {
    const s = setup();
    s.restart.mockImplementation(() => new Promise<void>(() => {}));
    s.away(LONG_AWAY_MS);
    const p = s.trade().catch((e) => e);
    await flush();
    s.asks.shown()!.cancel();
    expect(walletStopOf(await p)?.kind).toBe('early');
    expect(s.sent).toHaveLength(0);
  });
  it('passes on no request whose panel closed on the way, and tells two network switches apart', async () => {
    const s = setup();
    s.slow.on = true;
    const pass = (method: string, params: unknown) => (s.client.request as (a: unknown) => Promise<unknown>)({ topic: 't', request: { method, params } });
    const params = [{ data: '0xe21fd0e9' }];
    void s.request('eth_sendTransaction', params);
    s.asks.hide(null);
    await expect(pass('eth_sendTransaction', params)).rejects.toMatchObject({ kind: 'unsent' });
    const [one, two] = [[{ chainId: '0x2105' }], [{ chainId: '0x2105' }]];
    void s.request('wallet_switchEthereumChain', [{ chainId: '0x2105' }]);
    void s.request('wallet_switchEthereumChain', [{ chainId: '0x2105' }]);
    await pass('wallet_switchEthereumChain', one);
    await pass('wallet_switchEthereumChain', two);
    const wrote = (id: number, p: unknown) => s.history.emit('history_created', { id, request: { method: 'wc_sessionRequest', params: { request: { method: 'wallet_switchEthereumChain', params: p } } } });
    wrote(92, two);
    s.history.emit('history_updated', { id: 92, response: { result: null } });
    expect(s.asks.shown()).toBeNull(); // the second one is answered, the first not written down yet
    wrote(91, one);
    expect(s.asks.shown()).not.toBeNull();
  });
  it('leaving a panel hides only what that panel asked', async () => {
    const s = setup();
    s.asks.claim('header', 'switch');
    s.asks.claim('a panel');
    void s.request('wallet_switchEthereumChain', [{ chainId: '0x2105' }]);
    await flush();
    s.asks.hide('a panel');
    expect(s.asks.shown()).not.toBeNull();
    s.asks.hide('header');
    expect(s.asks.shown()).toBeNull();
  });
  it('renews a connection that brings no answer after a return, once and without holding anything up', async () => {
    const s = setup();
    void s.trade();
    await flush();
    s.taken(1);
    s.away(10_000);
    expect(s.restart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(NO_ANSWER_MS);
    expect(s.restart).toHaveBeenCalledTimes(1);
    expect(s.asks.shown()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.restart).toHaveBeenCalledTimes(1);
  });
  it('never restarts a connection the library is still opening', async () => {
    const s = setup();
    void s.trade();
    await flush();
    s.taken(1);
    s.client.core.relayer.connecting = true;
    s.away(10_000);
    await vi.advanceTimersByTimeAsync(NO_ANSWER_MS);
    expect(s.restart).not.toHaveBeenCalled();
  });
  it('leaves the connection alone when the answer came, and renews it on Cancel after a trip to the wallet', async () => {
    const s = setup();
    void s.trade();
    await flush();
    s.taken(1);
    s.away(10_000);
    s.history.emit('history_updated', { id: 1, response: { result: HASH } });
    await vi.advanceTimersByTimeAsync(NO_ANSWER_MS);
    expect(s.restart).not.toHaveBeenCalled();
    void s.trade().catch(() => {});
    await flush();
    s.taken(2);
    s.away(1_000);
    s.asks.shown()!.cancel();
    expect(s.restart).toHaveBeenCalledTimes(1);
  });
  it.each(['page', 'account', 'announced account'])('sends nothing when the %s changed while the connection was renewed', async (what) => {
    const s = setup();
    let done = () => {};
    s.restart.mockImplementation(() => new Promise<void>((r) => (done = r)));
    s.away(LONG_AWAY_MS);
    const p = s.trade().catch((e) => e);
    await flush();
    if (what === 'page') s.asks.hide(null);
    else if (what === 'announced account') s.provider.accounts = ['0x2'];
    else s.session.namespaces = { eip155: { accounts: ['eip155:8453:0x2'] } };
    done();
    await flush();
    expect(walletStopOf(await p)?.kind).toBe('unsent');
    expect(s.sent).toHaveLength(0);
  });
  it('goes with its panel, and doesn’t open the wallet after that', async () => {
    const s = setup();
    const p = s.trade();
    await flush();
    s.asks.hide(null);
    expect(s.asks.shown()).toBeNull();
    await vi.advanceTimersByTimeAsync(OPEN_MS);
    expect(s.opened).toEqual([]);
    s.sent[0].settle({ value: HASH });
    expect(await p).toBe(HASH);
  });
  it('renews the connection only after a long break, and never while the wallet is asked', async () => {
    const s = setup();
    s.away(60_000);
    expect(s.restart).not.toHaveBeenCalled();
    s.away(LONG_AWAY_MS);
    expect(s.restart).toHaveBeenCalledTimes(1);
    await flush();
    void s.trade();
    await flush();
    s.away(LONG_AWAY_MS);
    expect(s.restart).toHaveBeenCalledTimes(1);
  });
  it('leaves a closed connection to the library, which opens it again itself', () => {
    const s = setup();
    s.client.core.relayer.connected = false;
    s.away(LONG_AWAY_MS);
    expect(s.restart).not.toHaveBeenCalled();
  });
  it('keeps the library listening after a restart', () => {
    const s = setup();
    s.relay.emit('relayer_connect');
    expect(s.client.core.relayer.reconnectInProgress).toBe(false);
  });
  it('shows nothing for a network switch the library does by itself', () => {
    const s = setup();
    s.slow.on = true;
    void s.request('wallet_switchEthereumChain', [{ chainId: '0x2105' }]);
    expect(s.asks.shown()).toBeNull();
  });
  it('opens the wallet for a network switch it has to approve', async () => {
    const s = setup();
    void s.request('wallet_switchEthereumChain', [{ chainId: '0x2105' }]);
    await vi.advanceTimersByTimeAsync(OPEN_MS);
    expect(s.asks.shown()).not.toBeNull();
    expect(s.opened).toHaveLength(1);
  });
  it('never opens a dangerous address', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', 'not a link']) expect(walletLink({ topic: 't' }, 1, true, JSON.stringify({ href }))).toBeNull();
  });
});
