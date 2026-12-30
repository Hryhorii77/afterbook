// Every request to a WalletConnect wallet (2026-12-30): buys, sells, approvals, baskets, loans, signatures. It sits on the
// WalletConnect provider itself, so no panel can go around it; Base Account, extensions and wallet in-app browsers never come here.
//
// Why: @walletconnect/sign-client opens the wallet app at the same moment it starts sending the request, and in a browser it
// never notices that its relay connection died (its own check runs in Node only). iOS freezes a page a few seconds after another
// app covers it, so a request could stay on the phone, or go into a dead connection, while the wallet opened with nothing to sign.
//
// What it does:
// - coming back to the page: a fresh relay connection, which also brings what the wallet said meanwhile. Quiet: no wallet opens;
// - before a request: the session must still exist and the relay must take a ping. Known to be dead: 'silent' is shown first. A
//   wallet that doesn't answer the ping is not called dead: iOS freezes it too, so a healthy one often can't (owner, 2026-12-30);
// - the wallet opens only once the relay has the request, and a button does the same, since Safari can block it without a tap;
// - back from the wallet with no answer to the ping either: 'silent' again. 20 seconds without an answer: 'unseen';
// - it never disconnects by itself, and a transaction that may still be open in the wallet is never followed by another one
//   without asking (openRequests.ts);
// - a request that had to wait for a choice is never sent afterwards: its panel may be gone and its price old, so the person
//   confirms once more ('settled', 'reconnected');
// - the sheet belongs to the panel that asked: once that is gone (Back, a swipe, another page), a request that never reached the wallet
//   ends quietly ('left'), and one that did is still followed, without its sheet. The next request then asks about it first.
import type { RunOf } from '../agent/ruleStore';
import { closeOnWord, closeOpen, markWent, noteOpen, openRequestsOf, type OpenRequest } from './openRequests';
import { takeAsking, type Asking } from './stillHere';
import { WalletStopError } from './walletStop';

export const ACK_MS = 3_000;
export const RESTART_MS = 4_000;
export const UNSEEN_MS = 20_000;
/** Back from the wallet: time for the relay to bring its answer. */
export const BACK_MS = 6_000;
/** Hidden for less, the connection is still good. */
const HIDDEN_MS = 3_000;
/** A request held up for longer than this is not sent: what the panel checked just before asking is too old. */
const HELD_UP_MS = 30_000;
/** After "Try anyway" the next request goes without the check that just failed. */
const TRY_MS = 90_000;
const REQUEST_TAG = 1108;
const PING_TAG = 1114;

type Fn = (...a: never[]) => void;
interface Events {
  on(event: string, fn: Fn): unknown;
  off(event: string, fn: Fn): unknown;
}
interface Session {
  topic: string;
  expiry: number;
  peer?: { metadata?: { name?: string; redirect?: { native?: string; universal?: string } } };
  sessionConfig?: { disableDeepLink?: boolean; byAfterbook?: boolean };
  namespaces?: Record<string, { accounts?: string[] }>;
}
interface HistoryRecord {
  id: number;
  response?: { result?: unknown; error?: unknown };
}
/** The parts of @walletconnect/ethereum-provider used here. */
export interface WcProvider {
  session?: Session;
  accounts: string[];
  modal?: unknown;
  setChainIds?(ids: string[]): void;
  setAccounts?(ids: string[]): void;
  request(args: { method: string; params?: unknown }, ...rest: unknown[]): Promise<unknown>;
  connect(opts?: { optionalChains?: number[] }): Promise<unknown>;
  signer: {
    session?: Session;
    cleanup?: () => Promise<void>;
    client: {
      request(args: { topic: string }): Promise<unknown>;
      ping(args: { topic: string }): Promise<void>;
      disconnect(args: { topic: string; reason: { code: number; message: string } }): Promise<void>;
      session: { keys: string[]; get(topic: string): Session; update(topic: string, next: Partial<Session>): Promise<void> };
      engine: { deleteSession(args: { topic: string; emitEvent: boolean }): Promise<void> };
      on?: (event: 'session_event', fn: (e: { topic: string; params: { event: { name: string; data: unknown } } }) => void) => void;
      core: { relayer: { events: Events; restartTransport(): Promise<void> }; history: { events: Events; values?: HistoryRecord[] } };
    };
  };
}
/** wagmi's connector, whose own answers must survive a session that ended. */
export interface WcConnector {
  uid: string;
  type: string;
  getProvider(args?: never): Promise<unknown>;
  getAccounts(): Promise<readonly `0x${string}`[]>;
  getChainId(): Promise<number>;
  isAuthorized(): Promise<boolean>;
  onDisconnect(error?: Error): void;
}

export type WaitStep = 'connecting' | 'sent' | 'silent' | 'unseen' | 'earlier' | 'maybe';
export type WaitChoice = 'open' | 'again' | 'try' | 'stop' | 'declined' | 'went' | 'other';
export interface Waiting {
  step: WaitStep;
  /** The wallet's own name, '' when it gave none. */
  wallet: string;
  /** There is an app on this phone to open. */
  canOpen: boolean;
  /** 'silent' only: there is still a session to try. */
  canTry: boolean;
}
/** A request answered after nobody waited for it any more. */
export interface LateAnswer extends OpenRequest {
  /** Null for a one-signature batch (the wallet answers with its own id), and when the person says it went through: after "Connect again" the
   *  old session can't bring the answer any more. */
  hash: string | null;
}

export interface GuardDeps {
  /** A rule run's buy went through, and the page that asked for it is gone (a reload). */
  onRun(late: LateAnswer & { run: RunOf }): void;
  /** What wagmi holds for a connector. */
  connection(uid: string): { accounts: readonly `0x${string}`[]; chainId: number } | null;
  txCount(account: string): Promise<number>;
  /** Connects through WalletConnect's own window, for a connector that has none (desktop's Rainbow, Trust…). */
  connectElsewhere(connector: WcConnector): Promise<void>;
  page: { hidden(): boolean; onChange(fn: () => void): void; open(url: string): void; onPhone: boolean; path(): string; /** Another tab changed the open requests. */ onOther(fn: () => void): void };
  chainId: number;
}

// viem falls back to wallet_sendTransaction for a wallet that refuses the first.
const MONEY = new Set(['eth_sendTransaction', 'wallet_sendTransaction', 'wallet_sendCalls']);
/** What viem and wagmi ask right after a refusal. */
const FOLLOW_UPS = new Set(['wallet_sendTransaction', 'wallet_addEthereumChain']);
/** How long a node may lag behind a transaction just sent. */
const COUNT_LAG_MS = 60_000;
/** Only what the person has to answer in the wallet; reads and quiet questions pass. */
const ASKS = /^(eth_send|eth_sign|personal_sign$|wallet_(send|addEthereumChain|watchAsset|grant|request))/;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** True when `p` finished in time, whatever it brought; it is never waited for longer. */
const inTime = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true, () => false), sleep(ms).then(() => false)]);

/** The link that opens this request in the wallet app, or null. The app's address comes from WalletConnect's own window
 *  (the wallet picked there), else from what the wallet said about itself. */
export function walletLink(session: Session | undefined, requestId: number | null, onPhone: boolean, saved: string | null): string | null {
  let href: string | undefined;
  try {
    href = (JSON.parse(saved ?? 'null') as { href?: string } | null)?.href;
  } catch {
    // Not WalletConnect's.
  }
  const own = session?.peer?.metadata?.redirect;
  if (!href && onPhone) href = own?.native || own?.universal;
  if (typeof href !== 'string' || !/^[a-z][a-z0-9+.-]*:\/\//i.test(href) || /^(javascript|data|vbscript|blob|file):/i.test(href)) return null;
  if (href.startsWith('https://t.me') || requestId === null || !session) return href;
  return `${href.replace(/\/$/, '')}/wc?requestId=${requestId}&sessionTopic=${session.topic}`;
}

export function createWalletGuard(deps: GuardDeps) {
  let shown: Waiting | null = null;
  let choose: ((c: WaitChoice) => void) | null = null;
  let reconnects = 0;
  /** Requests waiting for the one before them, each with how to start its time limit. */
  const waitingBehind = new Set<() => void>();
  /** The request being dealt with: whether its panel is gone, whether the wallet may have it, and how to stop waiting for it. */
  let now: { gone: () => boolean; out: boolean; drop: () => void; aside: () => boolean } | null = null;
  const stopped = () => new WalletStopError(now?.gone() ? 'left' : 'stopped');
  const heard = new Set<() => void>();
  const lateHeard = new Set<(late: LateAnswer) => void>();
  const lateKept: LateAnswer[] = [];
  const lateSeen: LateAnswer[] = [];
  const answerHeard = new Map<number, (late: LateAnswer) => void>();
  /** What the account's transaction count is at least, after what it sent from here: a node a block behind can answer less. */
  const countFrom = new Map<string, { count: number; until: number }>();
  /** Every card on screen was made before this: the panels build it again. */
  const renew = () => {
    reconnects++;
    tell();
  };
  /** Whoever asked writes it down; after a reload nobody is left, and a rule's run is found by its label. */
  const toAsker = (late: LateAnswer) => {
    const asker = answerHeard.get(late.id);
    if (asker) asker(late);
    else if (late.run) deps.onRun({ ...late, run: late.run });
  };
  const tell = () => heard.forEach((fn) => fn());
  const show = (next: Waiting | null) => {
    shown = next;
    tell();
  };
  const guards = new Map<WcProvider, ReturnType<typeof guardOne>>();

  function guardOne(provider: WcProvider, connector: WcConnector) {
    const client = provider.signer.client;
    const relayer = client.core.relayer;
    const forward = provider.request.bind(provider);
    let refreshing: Promise<unknown> | null = null;
    const connectors = [connector];
    let connecting: Promise<boolean> | null = null;
    let windowOpen = false;
    let cancelled = false;
    let tryUntil = 0;
    /** The transaction being asked for now: its id is known once the library writes it down, just before sending. */
    let active: { method: string; account: string; count: number | null; to?: string; id: number | null; unlisted?: true; run?: RunOf; answered: boolean; onAnswered: (r: { value: unknown } | { error: unknown }) => void; onNoted: () => void; onAccepted: () => void } | null = null;

    const alive = () => {
      const s = provider.session;
      return !!s && client.session.keys.includes(s.topic) && s.expiry * 1000 > Date.now();
    };
    // Rainbow, Trust, OKX and Zerion share one provider on desktop: the connector that counts is the one wagmi is connected with.
    const current = () => connectors.find((c) => deps.connection(c.uid)) ?? connector;
    const held = () => (provider.session ? null : deps.connection(current().uid));
    const sessionAccounts = () => provider.session?.namespaces?.eip155?.accounts ?? [];
    /** Accounts the wallet switched to by itself: it may only say so, without updating the session. */
    let announced: { topic: string; accounts: string[] } | null = null;
    client.on?.('session_event', ({ topic, params: { event } }) => {
      if (event.name === 'accountsChanged' && Array.isArray(event.data)) announced = { topic, accounts: event.data.map(String) };
    });
    const signsFor = (account: string) =>
      [...sessionAccounts(), ...(announced && announced.topic === provider.session?.topic ? announced.accounts : [])].some((a) => `:${a.toLowerCase()}`.endsWith(`:${account.toLowerCase()}`));
    /** A session approved after its window was closed: the library keeps it but tells nobody whose account it is. */
    const adopt = () => {
      const all = sessionAccounts();
      const here = all.filter((a) => a.startsWith(`eip155:${deps.chainId}:`));
      provider.setChainIds?.(here.length ? here.map(() => `eip155:${deps.chainId}`) : all);
      provider.setAccounts?.(all);
    };

    const refresh = () => (refreshing ??= inTime(relayer.restartTransport(), RESTART_MS).finally(() => (refreshing = null)));

    /** Whether the relay takes a message now; `onPong` runs if the wallet answers, however late. */
    const relayTakes = async (onPong: () => void) => {
      const topic = provider.session!.topic;
      let stop = () => {};
      const taken = new Promise<void>((resolve) => {
        const fn = ((m: { topic?: string; tag?: number }) => m.topic === topic && m.tag === PING_TAG && resolve()) as Fn;
        relayer.events.on('relayer_publish', fn);
        stop = () => relayer.events.off('relayer_publish', fn);
      });
      client.ping({ topic }).then(onPong, () => {});
      const ok = await inTime(taken, ACK_MS);
      stop();
      return ok;
    };
    const ready = async (onPong: () => void) => {
      if (refreshing) await refreshing;
      if (!alive()) return false;
      if (await relayTakes(onPong)) return alive();
      await refresh();
      return alive() && (await relayTakes(onPong)) && alive();
    };

    // The library would open the wallet itself, too early.
    const askClient = client.request.bind(client);
    client.request = async (args) => {
      const config = client.session.keys.includes(args.topic) ? client.session.get(args.topic).sessionConfig : undefined;
      if (client.session.keys.includes(args.topic) && !config?.disableDeepLink) {
        await client.session.update(args.topic, { sessionConfig: { ...config, disableDeepLink: true, byAfterbook: true } });
      }
      return askClient(args);
    };
    const opensItself = () => {
      const config = provider.session?.sessionConfig;
      return !config?.disableDeepLink || !!config.byAfterbook;
    };
    const link = () => {
      let saved: string | null = null;
      try {
        saved = localStorage.getItem('WALLETCONNECT_DEEPLINK_CHOICE');
      } catch {
        // Blocked storage.
      }
      return walletLink(provider.session, active?.id ?? null, deps.page.onPhone, saved);
    };
    const openWallet = () => {
      const url = link();
      if (url) deps.page.open(url);
    };
    const waiting = (step: WaitStep): Waiting => ({ step, wallet: provider.session?.peer?.metadata?.name?.trim() ?? '', canOpen: link() !== null, canTry: alive() });

    client.core.history.events.on('history_created', ((r: { id: number; request?: { method?: string; params?: { request?: { method?: string } } } }) => {
      if (!active || active.id !== null || r.request?.method !== 'wc_sessionRequest' || r.request.params?.request?.method !== active.method) return;
      active.id = r.id;
      // Before it is sent: from here on the wallet may have it.
      if (MONEY.has(active.method)) noteOpen({ id: r.id, account: active.account, at: Date.now(), count: active.count, to: active.to, ...(active.unlisted ? { unlisted: true as const } : {}), ...(active.method === 'wallet_sendCalls' ? { batch: true as const } : {}), ...(active.run ? { run: active.run } : {}) });
      active.onNoted();
    }) as Fn);
    const onAnswer = ((r: HistoryRecord) => {
      if (!r.response) return;
      const mine = active?.id === r.id;
      const good = r.response.error === undefined;
      if (mine) {
        active!.answered = true;
        active!.onAnswered(good ? { value: r.response.result } : { error: r.response.error });
      }
      const was = !mine && good ? markWent(r.id) : null;
      if (was) {
        const said = r.response.result;
        const late = { ...was, hash: !was.batch && typeof said === 'string' && /^0x[0-9a-f]{64}$/i.test(said) ? said : null };
        // The panel that asked writes it down first (a rule's run, a basket's stock), then the notice.
        lateSeen.push(late);
        toAsker(late);
        if (lateHeard.size) lateHeard.forEach((fn) => fn(late));
        else lateKept.push(late);
      } else if (mine || !good) closeOpen(r.id);
      answerHeard.delete(r.id);
      tellOpen();
    }) as (r: HistoryRecord) => void;
    client.core.history.events.on('history_updated', onAnswer as Fn);
    // Answers the library took in before this was listening (it starts by itself after a reload).
    client.core.history.values?.forEach(onAnswer);
    relayer.events.on('relayer_publish', ((m: { topic?: string; tag?: number; tvf?: { correlationId?: number } }) => {
      if (m.tag !== REQUEST_TAG || m.topic !== provider.session?.topic) return;
      // Another request's own message must not open the wallet before this one is on its way.
      // sign-client names the request in every message.
      if (active && m.tvf?.correlationId === active.id) active.onAccepted();
    }) as Fn);

    /** Ends the old session here and in the wallet, then connects through WalletConnect's window. wagmi isn't told in between, so
     *  the page and the amount on it stay. False when the person closed the window. Nothing before the window may hang: this is
     *  for a dead connection, where the library's own steps wait for ever. */
    const connectNow = async (windowUp: () => void) => {
      try {
        await refresh();
        if (cancelled) return false;
        const old = provider.session?.topic;
        if (old) {
          await inTime(client.disconnect({ topic: old, reason: { code: 6000, message: 'User disconnected.' } }), ACK_MS);
          if (client.session.keys.includes(old)) await inTime(client.engine.deleteSession({ topic: old, emitEvent: false }), ACK_MS);
          if (provider.signer.cleanup) await inTime(provider.signer.cleanup(), ACK_MS);
          provider.signer.session = undefined;
        }
        if (cancelled) return false;
        windowOpen = true;
        windowUp();
        if (provider.modal) await provider.connect({ optionalChains: [deps.chainId] });
        else await deps.connectElsewhere(current());
        tryUntil = 0;
        renew();
        return true;
      } catch {
        return false;
      }
    };
    /** Null: the person stopped waiting for it. */
    const connectAgain = async (): Promise<boolean | null> => {
      let windowUp = () => {};
      const up = new Promise<void>((resolve) => (windowUp = resolve));
      cancelled = false;
      const run = (connecting ??= connectNow(() => windowUp()).finally(() => {
        connecting = null;
        windowOpen = false;
      }));
      // WalletConnect's window has its own way out.
      if ((await ask(waiting('connecting'), Promise.race([up, run]))) !== 'stop') return run;
      cancelled = true;
      return null;
    };

    /** Shows `next` until the person chooses; `until` resolving first takes it away and gives null. */
    const ask = async (next: Waiting, until?: Promise<unknown>): Promise<WaitChoice | null> => {
      const left = now?.gone() ?? false;
      if (left && !now!.out) return 'stop';
      const chosen = new Promise<WaitChoice>((resolve) => (choose = resolve));
      show(left ? null : next);
      const got = await Promise.race([chosen, ...(until ? [until.then(() => null, () => null)] : [])]);
      choose = null;
      show(null);
      return got;
    };

    /** An earlier transaction may still be open in the wallet: it must be over before a new one is asked for. Every way out
     *  but "there is none" ends this request: the person confirms the new one again, on numbers of now. */
    const settleEarlier = async (account: string) => {
      for (;;) {
        const open = openRequestsOf(account);
        const went = open.filter((r) => r.went);
        if (went.length) {
          went.forEach((r) => closeOpen(r.id));
          renew(); // no card made before this may stay a tap away from doing it twice
          throw new WalletStopError('sent-earlier');
        }
        if (!open.length) return;
        /** How many of the account's transactions went out since; null when there is nothing to compare with. */
        const since = async () => {
          const before = Math.min(...open.map((r) => r.count ?? Infinity));
          if (before === Infinity) return null;
          const now = await Promise.race([deps.txCount(account), sleep(ACK_MS).then(() => null)]);
          if (now === null) throw new Error('The transaction count was not read in time.');
          return { out: now - before, now };
        };
        let check = () => {};
        const answered = new Promise<void>((resolve) => {
          check = () => {
            const now = openRequestsOf(account);
            if (now.some((r) => r.went) || !now.length) resolve();
          };
          openHeard.add(check);
        });
        const sentEarlier = (n: number) => {
          // No more than went out: another one may still be open. Read again: the list may have changed during the question.
          for (const r of [...openRequestsOf(account)].sort((x, y) => x.at - y.at).slice(0, n)) {
            closeOnWord(r.id, 'told');
            toAsker({ ...r, hash: null });
          }
          renew();
          return new WalletStopError('sent-earlier');
        };
        const gone = await since().catch(() => null);
        if (gone && gone.out > 0) {
          // The account sent something, which can as well be a transfer made in the wallet: only the person knows.
          const said = await ask(waiting('maybe'), answered);
          openHeard.delete(check);
          if (said === 'went') throw sentEarlier(gone.out);
          if (said === 'other') openRequestsOf(account).forEach((r) => r.count !== null && noteOpen({ ...r, count: gone.now }));
          else if (said !== null) throw stopped();
          else if (!openRequestsOf(account).length) {
            renew();
            throw new WalletStopError('settled'); // Settled in the wallet or another tab: confirmed again, never sent after a question.
          }
          continue;
        }
        const choice = await ask(waiting('earlier'), answered);
        openHeard.delete(check);
        if (choice === 'open') openWallet();
        else if (choice === 'went') throw sentEarlier(1);
        else if (choice === 'declined') {
          // The person's word, held against the chain: when that can't be read now, it isn't taken.
          const sent = await since().catch(() => undefined);
          if (sent === undefined) continue;
          if (sent !== null && sent.out > 0) continue;
          // Signed while the chain was being read: that is the answer.
          const left = openRequestsOf(account);
          if (left.some((r) => r.went)) continue;
          left.forEach((r) => closeOnWord(r.id, 'declined'));
          renew();
          throw new WalletStopError('settled');
        } else if (choice !== null) throw stopped();
        else if (!openRequestsOf(account).length) {
          renew();
          throw new WalletStopError('settled'); // Declined in the wallet meanwhile.
        }
      }
    };

    const guarded = async (args: { method: string; params?: unknown }, rest: unknown[], askedAt: number, askedOn: string, asking: Asking | null, me: NonNullable<typeof now>): Promise<unknown> => {
      const list = (Array.isArray(args.params) ? args.params : []) as unknown[];
      const params = (typeof list[0] === 'object' ? list[0] : undefined) as { from?: string; to?: string } | undefined;
      const isAddress = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-f]{40}$/i.test(v);
      const named = params?.from ?? (args.method === 'personal_sign' ? [list[1]] : list).find(isAddress);
      const account = named ?? provider.accounts[0] ?? deps.connection(current().uid)?.accounts[0] ?? '';
      const money = MONEY.has(args.method);
      let pong = false;
      let onLatePong = () => {};
      const onPong = () => {
        pong = true;
        onLatePong();
      };

      // One the person stopped waiting for is still being given up, or its window is still open.
      if (connecting && (await ask(waiting('connecting'), connecting)) === 'stop') throw stopped();
      while (!(await ready(onPong))) {
        if (alive() && Date.now() < tryUntil) break;
        const choice = await ask(waiting('silent'));
        if (choice === 'again') {
          const connected = await connectAgain();
          if (connected) throw new WalletStopError('reconnected');
          if (connected === false) continue;
        }
        if (choice !== 'try') throw stopped();
        if (!alive()) continue;
        tryUntil = Date.now() + TRY_MS;
        renew();
        throw new WalletStopError('settled');
      }
      if (money) await settleEarlier(account);
      const read = money ? await Promise.race([deps.txCount(account).catch(() => null), sleep(ACK_MS).then(() => null)]) : null;
      // Only for a moment: a transaction that was dropped never counts, and a count set too high would hide the next one.
      const least = countFrom.get(account.toLowerCase());
      const count = read === null ? null : Math.max(read, least && Date.now() < least.until ? least.count : 0);

      // Right before sending, with nothing awaited after it. The page moved on, or this waited behind another request:
      if (me.gone()) {
        renew();
        throw stopped();
      }
      // The address changes at once on Back, while the old panel can stay up until the next page is ready.
      if (deps.page.path() !== askedOn || Date.now() - askedAt > HELD_UP_MS) {
        renew();
        throw new WalletStopError('settled');
      }
      // The wallet may have been connected with another account meanwhile: it must never sign what was built for this one.
      if (!alive()) {
        renew();
        throw new WalletStopError('settled');
      }
      if (named && !signsFor(named)) {
        adopt();
        renew();
        throw new WalletStopError('reconnected');
      }

      let accepted = false;
      let left = false;
      let doubted = false;
      let wake = () => {};
      let watch: ReturnType<typeof setTimeout> | undefined;
      let next: WaitStep = 'sent';
      const to = (step: WaitStep, ms: number) => {
        clearTimeout(watch);
        watch = setTimeout(() => {
          next = step;
          wake();
        }, ms);
      };
      let heardIt = (_: { value: unknown } | { error: unknown }) => {};
      const heardAnswer = new Promise<{ value: unknown } | { error: unknown }>((resolve) => (heardIt = resolve));
      active = {
        method: args.method, account, count, to: params?.to, id: null, unlisted: asking?.unlisted, run: asking?.run, answered: false, onAnswered: (r) => heardIt(r),
        onNoted: () => wake(),
        onAccepted: () => {
          if (accepted) return;
          accepted = true;
          if (opensItself() && !deps.page.hidden() && !me.gone() && deps.page.path() === askedOn) openWallet();
          to('unseen', UNSEEN_MS);
          next = 'sent';
          wake();
        },
      };
      const mine = active;
      /** Named only for a transaction: the open list keeps nothing else, so nobody is told later how a signature ended. */
      const tracked = () => (money ? mine.id : null);
      let dropped = false;
      me.out = true;
      me.drop = () => {
        dropped = true;
        wake();
      };
      // Not written down yet: the next transaction couldn't warn about it, so a stray tap must not let it go. The sheet comes back.
      me.aside = () => {
        if (mine.id !== null) return false;
        next = 'sent';
        to('unseen', UNSEEN_MS);
        return true;
      };
      const onPage = () => {
        if (deps.page.hidden()) left = accepted;
        else if (left) {
          left = false;
          if (pong) to('unseen', UNSEEN_MS);
          else {
            doubted = true;
            to('silent', BACK_MS);
          }
        }
      };
      pageHeard.add(onPage);
      // The wallet's answer to the ping can reach a page that was frozen only after it is back: then it is awake after all.
      onLatePong = () => {
        if (!doubted) return;
        doubted = false;
        next = 'sent';
        to('unseen', UNSEEN_MS);
        wake();
      };
      let over = false;
      // The wallet's answer counts even when the library still waits for the relay to confirm its own message.
      const answer: Promise<{ value: unknown } | { error: unknown }> = Promise.race([
        forward(args, ...rest).then((value) => ({ value }), (error: unknown) => ({ error })),
        heardAnswer.then((r) => sleep(ACK_MS).then(() => r)),
      ]).then((r) => ((over = true), r));
      // Not taken by the relay at all: the same question after the same time.
      to('unseen', UNSEEN_MS);
      try {
        while (!over) {
          // The next request can't wait behind one whose panel is gone: it asks about this one first. Only once it is written down:
          // the library can take seconds to do that and sends it all the same.
          if (dropped && !mine.answered && mine.id !== null) throw new WalletStopError('stopped', tracked());
          const changed = new Promise<void>((resolve) => (wake = resolve));
          const step = next;
          const until = Promise.race([answer, changed]);
          let choice: WaitChoice | null = null;
          if (step === 'sent' && !accepted) await until;
          else choice = await ask(waiting(step), until);
          if (choice === null) continue;
          if (choice === 'stop' || choice === 'again') {
            const connected = choice === 'again' ? await connectAgain() : null;
            // The wallet's answer can come in while its old session is being ended: then it is the answer.
            if (mine.answered) break;
            if (connected === false && !over) {
              next = 'silent';
              continue;
            }
            throw new WalletStopError(connected ? 'reconnected' : 'stopped', tracked());
          }
          // The same request, never a second one.
          openWallet();
          next = 'sent';
          to('unseen', UNSEEN_MS);
        }
      } finally {
        clearTimeout(watch);
        pageHeard.delete(onPage);
        if (active === mine) active = null;
      }
      const got = await answer;
      if ('value' in got) {
        if (count !== null && args.method !== 'wallet_sendCalls') countFrom.set(account.toLowerCase(), { count: count + 1, until: Date.now() + COUNT_LAG_MS });
        return got.value;
      }
      // Ended by the library, not by the wallet's answer (expired, not published, the session ended under it): it may still be
      // signed there, so whoever asked can be told.
      throw mine.id !== null && !mine.answered ? new WalletStopError('expired', tracked()) : got.error;
    };

    /** A switch to a network the session doesn't cover is the wallet's to approve; any other one the library does by itself. */
    const asksToSwitch = (args: { method: string; params?: unknown }) => {
      if (args.method !== 'wallet_switchEthereumChain' || !provider.session) return false;
      const id = (args.params as { chainId?: string }[] | undefined)?.[0]?.chainId;
      // Without 0x it is the library itself, passing on a change the wallet just made: nothing for the person to answer.
      if (!id?.startsWith('0x')) return false;
      const to = Number(id);
      return !provider.session.namespaces?.eip155?.accounts?.some((a) => a.startsWith(`eip155:${to}:`));
    };
    let last: Promise<unknown> = Promise.resolve();
    /** A network switch that ended here: wagmi takes any error for a missing network and asks to add it at once. */
    let switchEnded: { at: number; error: unknown } | null = null;
    /** A request the wallet refused: viem and wagmi can ask the same in another way at once, for the same panel. */
    let refused: { at: number; asking: Asking | null; page: string } | null = null;
    provider.request = (args, ...rest) => {
      if (!ASKS.test(args.method) && !asksToSwitch(args)) {
        const was = held();
        if (was && args.method === 'eth_chainId') return Promise.resolve(`0x${was.chainId.toString(16)}`);
        if (was && args.method === 'eth_accounts') return Promise.resolve([...was.accounts]);
        return forward(args, ...rest);
      }
      const ended = switchEnded;
      switchEnded = null;
      if (ended && args.method === 'wallet_addEthereumChain' && Date.now() - ended.at < 1000) return Promise.reject(ended.error);
      const first = refused;
      refused = null;
      const again = first && FOLLOW_UPS.has(args.method) && Date.now() - first.at < 1000 ? first : null;
      const page = again?.page ?? deps.page.path();
      const asking = takeAsking(args, again?.asking);
      const asked = [Date.now(), page, asking] as const;
      // The panel says itself whether it is gone; the address only speaks for a request without one (picking the stock already open on
      // /markets changes the address and keeps the panel). Left once is left for good: coming back to the page doesn't bring its sheet back, so a new request must not wait for it.
      let gone = false;
      const me = { gone: () => (gone ||= asking ? !asking.here() : deps.page.path() !== page), out: false, drop: () => {}, aside: () => false };
      const before = last;
      // A left request that is never written down can't be asked about, and may still go out: the new one ends instead, unsent, once
      // that one has been in the way for this long since it was left.
      let giveUp = () => {};
      const tooLong = new Promise<void>((_, reject) => (giveUp = () => reject(new WalletStopError('held'))));
      tooLong.catch(() => {});
      const limit = () => {
        const ahead = now;
        void sleep(UNSEEN_MS).then(() => ahead && now === ahead && giveUp());
      };
      waitingBehind.add(limit);
      if (now?.out && now.gone()) {
        now.drop();
        limit();
      }
      const run = Promise.race([before, tooLong])
        .finally(() => waitingBehind.delete(limit))
        .then(() => guarded(args, rest, ...asked, (now = me)))
        .finally(() => {
          if (now === me) now = null;
        });
      const over = run.catch((error) => {
        if (!(error instanceof WalletStopError)) refused = { at: Date.now(), asking, page };
        else if (args.method === 'wallet_switchEthereumChain') switchEnded = { at: Date.now(), error };
      });
      last = Promise.all([before, over]);
      return run;
    };

    return {
      held,
      join: (c: WcConnector) => void (connectors.includes(c) || connectors.push(c)),
      /** Before wagmi reads whose account it is. */
      settle: () => {
        if (provider.session && !provider.accounts.length && !connecting && deps.connection(current().uid)) adopt();
      },
      // While the connect window is open the approval comes through this same connection.
      back: () => void ((connecting ? windowOpen : provider.session) && refresh()),
    };
  }

  const pageHeard = new Set<() => void>();
  const openHeard = new Set<() => void>();
  const tellOpen = () => [...openHeard].forEach((fn) => fn());
  let hiddenAt: number | null = null;
  deps.page.onChange(() => {
    if (deps.page.hidden()) hiddenAt ??= Date.now();
    else if (hiddenAt !== null) {
      if (Date.now() - hiddenAt >= HIDDEN_MS) guards.forEach((g) => g.back());
      hiddenAt = null;
    }
    [...pageHeard].forEach((fn) => fn());
  });

  deps.page.onOther(tellOpen);

  /** Puts the guard on one connector. A session the wallet ended is not passed on to wagmi: the page would drop the trade and its
   *  amount before the person could connect again. The next request says so; a reload shows them signed out. */
  function install(connector: WcConnector) {
    const { getProvider, getAccounts, getChainId, isAuthorized } = connector;
    let one: ReturnType<typeof guardOne> | null = null;
    connector.getProvider = async (args) => {
      const provider = (await getProvider.call(connector, args)) as WcProvider | undefined;
      if (provider && !one) {
        one = guards.get(provider) ?? guardOne(provider, connector);
        guards.set(provider, one);
        one.join(connector);
      }
      one?.settle();
      return provider;
    };
    const held = () => (one && one.held() ? deps.connection(connector.uid) : null);
    connector.getAccounts = async () => held()?.accounts ?? getAccounts.call(connector);
    connector.getChainId = async () => held()?.chainId ?? getChainId.call(connector);
    connector.isAuthorized = async () => (held() ? false : isAuthorized.call(connector));
    connector.onDisconnect = () => {};
    void connector.getProvider().catch(() => {});
  }

  return {
    install,
    subscribe: (fn: () => void) => {
      heard.add(fn);
      return () => void heard.delete(fn);
    },
    shown: () => shown,
    reconnects: () => reconnects,
    choose: (c: WaitChoice) => choose?.(c),
    /** The screen changed: the sheet goes with the panel that asked. */
    leave: () => {
      if (!now?.gone()) return;
      if (now.out && waitingBehind.size) {
        now.drop(); // another one waits behind it
        waitingBehind.forEach((limit) => limit());
      }
      if (!shown) return;
      if (now.out && shown.step !== 'connecting') show(null);
      else choose?.('stop');
    },
    /** A tap beside the sheet: "Stop waiting", except while the request was only just sent or isn't written down yet, when the sheet comes back if nothing happens. */
    dismiss: () => {
      if (shown?.step === 'sent' || (shown?.step !== 'connecting' && now?.aside())) show(null);
      else choose?.('stop');
    },
    /** What the wallet says about a request nobody waits for any more (WalletStopError.requestId), for the panel that asked. */
    whenAnswered: (id: number, fn: (late: LateAnswer) => void) => {
      const seen = lateSeen.find((l) => l.id === id);
      if (seen) fn(seen);
      else answerHeard.set(id, fn);
    },
    onLate: (fn: (late: LateAnswer) => void) => {
      lateHeard.add(fn);
      lateKept.splice(0).forEach(fn);
      return () => void lateHeard.delete(fn);
    },
  };
}
