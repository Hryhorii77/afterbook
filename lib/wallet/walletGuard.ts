// Every request to a WalletConnect wallet (2026-12-30): buys, sells, approvals, baskets, loans, signatures. It sits on the
// WalletConnect provider itself, so no panel can go around it; Base Account, extensions and wallet in-app browsers never come here.
//
// Why: @walletconnect/sign-client opens the wallet app at the same moment it starts sending the request, and in a browser it
// never notices that its relay connection died (its own check runs in Node only). iOS freezes a page a few seconds after another
// app covers it, so a request could stay on the phone, or go into a dead connection, while the wallet opened with nothing to sign.
//
// What it does (made smaller 2026-12-31: it asked about earlier requests before a new one, and blocked real trades):
// - keeps the library listening: after a restart it never subscribed again from the second one on, so it could send but heard no
//   answer (`listening` below);
// - coming back to the page: a fresh relay connection, which also brings what the wallet said meanwhile. Quiet: no wallet opens;
// - before a request: the relay must take a ping, else the connection is renewed once, and then the request goes out; when even that
//   didn't help, the bar offers "Connect again" at once. A session that ended opens the connect window at once, for a fresh tap only;
// - the wallet opens only once the relay has the request, and a button does the same, since Safari can block it without a tap;
// - one small bar while waiting: open the wallet, or stop waiting. No answer after coming back, or for 20 seconds: also "Connect again".
//   A tap beside it only puts it away: nothing but "Stop waiting" ends a request;
// - nothing is asked about an earlier request. One signed late is told, and stops the next transaction once (an approval doesn't);
// - after a new connection the person confirms once more, on numbers of now ('settled', 'reconnected');
// - the bar belongs to the panel that asked: once that is gone (Back, a swipe, another page), a request that never reached the wallet
//   ends quietly ('left'), and one that did is still followed, without its bar.
import type { RunOf } from '../agent/ruleStore';
import { closeOpen, markWent, noteOpen, openRequestsOf, type OpenRequest } from './openRequests';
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
      core: { relayer: { events: Events; reconnectInProgress?: boolean; restartTransport(): Promise<void> }; history: { events: Events; values?: HistoryRecord[] } };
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

export type WaitStep = 'connecting' | 'reaching' | 'sent' | 'unseen';
export type WaitChoice = 'open' | 'again' | 'stop';
export interface Waiting {
  step: WaitStep;
  /** The wallet's own name, '' when it gave none. */
  wallet: string;
  /** There is an app on this phone to open, and it can show the request and answer it. */
  canOpen: boolean;
  /** Opening the wallet is no use: the relay hasn't taken the request, or its session is over and an answer can't be read. */
  noUse?: true;
}
/** A request answered after nobody waited for it any more. */
export interface LateAnswer extends OpenRequest {
  /** Null for a one-signature batch: the wallet answers with its own id. */
  hash: string | null;
}

export interface GuardDeps {
  /** A rule run's buy went through, and the page that asked for it is gone (a reload). */
  onRun(late: LateAnswer & { run: RunOf }): void;
  /** What wagmi holds for a connector. */
  connection(uid: string): { accounts: readonly `0x${string}`[]; chainId: number } | null;
  /** Connects through WalletConnect's own window, for a connector that has none (desktop's Rainbow, Trust…). */
  connectElsewhere(connector: WcConnector): Promise<void>;
  page: { hidden(): boolean; onChange(fn: () => void): void; open(url: string): void; onPhone: boolean; path(): string; };
  chainId: number;
}

// viem falls back to wallet_sendTransaction for a wallet that refuses the first.
const MONEY = new Set(['eth_sendTransaction', 'wallet_sendTransaction', 'wallet_sendCalls']);
/** What viem and wagmi ask right after a refusal. */
const FOLLOW_UPS = new Set(['wallet_sendTransaction', 'wallet_addEthereumChain']);
const APPROVE = '0x095ea7b3';
/** approve(spender, 0): takes a permission away. */
const REVOKE = /^0x095ea7b3[0-9a-f]{64}0{64}/;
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
  let now: { gone: () => boolean; out: boolean; drop: () => void; aside: () => void } | null = null;
  const stopped = () => new WalletStopError(now?.gone() ? 'left' : 'stopped');
  const heard = new Set<() => void>();
  const lateHeard = new Set<(late: LateAnswer) => void>();
  const lateKept: LateAnswer[] = [];
  const lateSeen: LateAnswer[] = [];
  const answerHeard = new Map<number, (late: LateAnswer) => void>();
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
    /** The transaction being asked for now: its id is known once the library writes it down, just before sending. */
    let active: { method: string; account: string; to?: string; approval?: true; revoke?: boolean; id: number | null; unlisted?: true; run?: RunOf; answered: boolean; heard: Promise<unknown>; onAnswered: (r: { value: unknown } | { error: unknown }) => void; onNoted: () => void; onAccepted: () => void } | null = null;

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

    // The library (sign-client 2.21) sets this on a disconnect and clears it only in a timer that a restart never starts. While it is
    // set, the next disconnect doesn't put the subscriptions aside, and the new connection then asks the relay for none of them: the
    // page can send but hears nothing, neither an answer nor a new session. A connection that is up is not reconnecting any more.
    const listening = (() => void (relayer.reconnectInProgress = false)) as Fn;
    relayer.events.on('relayer_connect', listening);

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
    /** The connection is as good as it gets: the ping went through, or it was renewed once. False when the relay still takes nothing. */
    const ready = async (onPong: () => void) => {
      if (refreshing) await refreshing;
      if (!alive() || (await relayTakes(onPong))) return true;
      await refresh();
      return !alive() || relayTakes(onPong); // also time for the relay to say that the wallet ended the session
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
    const waiting = (step: WaitStep, taken = true): Waiting => {
      const useful = taken && alive(); // the link outlives the session
      return { step, wallet: provider.session?.peer?.metadata?.name?.trim() ?? '', canOpen: useful && link() !== null, ...(useful ? {} : { noUse: true as const }) };
    };

    client.core.history.events.on('history_created', ((r: { id: number; request?: { method?: string; params?: { request?: { method?: string } } } }) => {
      if (!active || active.id !== null || r.request?.method !== 'wc_sessionRequest' || r.request.params?.request?.method !== active.method) return;
      active.id = r.id;
      // Before it is sent: from here on the wallet may have it.
      if (MONEY.has(active.method)) noteOpen({ id: r.id, account: active.account, at: Date.now(), to: active.to, ...(active.approval ? { approval: true as const } : {}), ...(active.revoke ? { revoke: true as const } : {}), ...(active.unlisted ? { unlisted: true as const } : {}), ...(active.method === 'wallet_sendCalls' ? { batch: true as const } : {}), ...(active.run ? { run: active.run } : {}) });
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
        const asked = active;
        await refresh();
        // The renewal can bring the answer of a request already signed; once its session is ended it can't be read any more.
        if (asked && !asked.answered && !cancelled && provider.session) await inTime(asked.heard, ACK_MS);
        if (cancelled || asked?.answered) return false;
        const old = provider.session?.topic;
        if (old) {
          await inTime(client.disconnect({ topic: old, reason: { code: 6000, message: 'User disconnected.' } }), ACK_MS);
          if (client.session.keys.includes(old)) await inTime(client.engine.deleteSession({ topic: old, emitEvent: false }), ACK_MS);
          if (provider.signer.cleanup) await inTime(provider.signer.cleanup(), ACK_MS);
          provider.signer.session = undefined;
        }
        if (cancelled || asked?.answered) return false;
        windowOpen = true;
        windowUp();
        if (provider.modal) await provider.connect({ optionalChains: [deps.chainId] });
        else await deps.connectElsewhere(current());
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

    /** An earlier one was signed after nobody waited for it: the person is told once, before the same is bought twice. */
    const stopForLate = (account: string) => {
      const went = openRequestsOf(account).filter((r) => r.went);
      went.forEach((r) => closeOpen(r.id));
      if (went.every((r) => r.approval)) return;
      renew(); // no card made before this may stay a tap away from doing it twice
      throw new WalletStopError('sent-earlier');
    };

    const guarded = async (args: { method: string; params?: unknown }, rest: unknown[], askedAt: number, askedOn: string, asking: Asking | null, me: NonNullable<typeof now>): Promise<unknown> => {
      const list = (Array.isArray(args.params) ? args.params : []) as unknown[];
      const params = (typeof list[0] === 'object' ? list[0] : undefined) as { from?: string; to?: string; data?: string } | undefined;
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
      const reaching = ready(onPong).catch(() => false);
      if (!(await inTime(reaching, ACK_MS)) && (await ask(waiting('reaching'), reaching)) === 'stop') throw stopped();
      const taken = await reaching;

      // From here to sending nothing is awaited. The page moved on, or this waited behind another request: neither the connect window
      // nor the wallet may open for a tap that old.
      if (me.gone()) {
        renew();
        throw stopped();
      }
      // The address changes at once on Back, while the old panel can stay up until the next page is ready.
      if (deps.page.path() !== askedOn || Date.now() - askedAt > HELD_UP_MS) {
        renew();
        throw new WalletStopError('settled');
      }
      if (!alive()) {
        if (await connectAgain()) throw new WalletStopError('reconnected');
        throw stopped();
      }
      if (money) stopForLate(account);
      // The wallet may have been connected with another account meanwhile: it must never sign what was built for this one.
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
      const data = params?.data?.toLowerCase();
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
        method: args.method, account, to: params?.to, approval: data?.startsWith(APPROVE) || undefined, revoke: !!data && REVOKE.test(data), id: null, unlisted: asking?.unlisted, run: asking?.run, answered: false, heard: heardAnswer, onAnswered: (r) => heardIt(r),
        onNoted: () => {
          if (!taken && !accepted) next = 'unseen'; // no use in 20 more seconds: "Connect again" is on offer now
          wake();
        },
        onAccepted: () => {
          if (accepted) return;
          accepted = true;
          if (opensItself() && !connecting && !deps.page.hidden() && !me.gone()) openWallet();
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
      // A stray tap must not let a request go that the wallet may still sign: the bar comes back.
      me.aside = () => {
        next = 'sent';
        to('unseen', UNSEEN_MS);
      };
      const onPage = () => {
        if (deps.page.hidden()) left = accepted;
        else if (left) {
          left = false;
          if (pong) to('unseen', UNSEEN_MS);
          else {
            doubted = true;
            to('unseen', BACK_MS);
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
          // The next request can't wait behind one whose panel is gone: it goes out by itself. Only once it is written down:
          // the library can take seconds to do that and sends it all the same.
          if (dropped && !mine.answered && mine.id !== null) throw new WalletStopError('stopped', tracked());
          const changed = new Promise<void>((resolve) => (wake = resolve));
          const step = next;
          const until = Promise.race([answer, changed]);
          let choice: WaitChoice | null = null;
          if (step === 'sent' && !accepted) {
            // The relay is slow to take it: a bar with "Stop waiting", never a locked page that says nothing. Only once it is written down
            // (that wakes this loop): one given up before that couldn't be told when signed late.
            if (mine.id === null) await until;
            else if (!(await inTime(until, ACK_MS))) choice = await ask(waiting('reaching'), until);
          } else choice = await ask(waiting(step, accepted), until);
          if (choice === null) continue;
          if (choice === 'stop' || choice === 'again') {
            const connected = choice === 'again' ? await connectAgain() : null;
            // The wallet's answer can come in while its old session is being ended: then it is the answer.
            if (mine.answered) break;
            if (connected === false && !over) {
              next = 'unseen';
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
      if ('value' in got) return got.value;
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
      const me = { gone: () => (gone ||= asking ? !asking.here() : deps.page.path() !== page), out: false, drop: () => {}, aside: () => {} };
      const before = last;
      // A left request that is never written down can't be told or recorded when signed late, and may still go out: the new one ends instead, unsent, once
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
  let hiddenAt: number | null = null;
  deps.page.onChange(() => {
    if (deps.page.hidden()) hiddenAt ??= Date.now();
    else if (hiddenAt !== null) {
      if (Date.now() - hiddenAt >= HIDDEN_MS) guards.forEach((g) => g.back());
      hiddenAt = null;
    }
    [...pageHeard].forEach((fn) => fn());
  });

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
    /** A tap beside the bar puts it away and ends nothing: it comes back if the wallet stays quiet. */
    dismiss: () => {
      if (shown?.step === 'connecting') return; // over in seconds, and it has its own "Stop waiting"
      if (shown?.step === 'unseen') now?.aside();
      show(null);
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
