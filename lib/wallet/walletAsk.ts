// What a WalletConnect wallet is being asked to sign now (2026-12-31), for the trade's own button: it opens the wallet, and Cancel
// stops waiting. Base Account, extensions and wallet in-app browsers never come here.
//
// It replaced a guard that checked the connection before each request and opened the wallet only once the relay confirmed it had the
// request: on the owner's iPhone that confirmation didn't come after the first trip to the wallet, so nothing opened. Nothing here
// holds a request back or asks a question.
// - The wallet opens by itself once per request: as soon as the relay has it, or OPEN_MS after it was written down. An iPhone can
//   refuse that without a fresh tap; the button does the same.
// - The library's own opening stays off (`disableDeepLink`): it opens the wallet for quiet questions too (wallet_getCapabilities).
// - The wallet's answer is read where the library writes it down, since the library holds it back until its own message is confirmed.
import { WalletStopError, type AskKind } from './walletStop';

export const OPEN_MS = 500;
/** Away for this long, the connection is renewed on the way back; never while the wallet is being asked. */
export const LONG_AWAY_MS = 5 * 60_000;
const RENEW_MS = 4_000;
const ANSWER_MS = 1_000;
/** Back from the wallet with no answer this long after: the connection may have died there while still looking open. */
export const NO_ANSWER_MS = 4_000;
/** The library's own limit for a request. */
const EXPIRY_MS = 5 * 60_000;
/** How long one that ended here is still listened for: a swap expires onchain about 20 minutes after it is built. */
export const FORGET_MS = 25 * 60_000;
const REQUEST_TAG = 1108;

/** What a panel is about to ask the wallet for, so that the request is known as its own (`claim`). */
export type Asked =
  | { kind: 'tx'; to: string; data: string }
  | { kind: 'batch'; calls: readonly { to: string; data: string }[] }
  /** The message's bytes as hex. */
  | { kind: 'text'; hex: string }
  /** A value only this typed data has, such as its nonce. */
  | { kind: 'typed'; has: string };

const low = (v: unknown) => String(v ?? '').toLowerCase();
/** The same contract and calldata; what is sent can have the Builder Code after it. */
const sameCall = (sent: { to?: unknown; data?: unknown } | undefined, a: { to: string; data: string }) => low(sent?.to) === low(a.to) && low(sent?.data).startsWith(low(a.data));
function isAsked(a: Asked, method: string, params: unknown): boolean {
  const p = (Array.isArray(params) ? params : []) as unknown[];
  if (a.kind === 'tx') return /^(eth|wallet)_sendTransaction$/.test(method) && sameCall(p[0] as { to?: string }, a);
  if (a.kind === 'text') return method === 'personal_sign' && low(p[0]) === low(a.hex);
  if (a.kind === 'typed') return method.startsWith('eth_signTypedData') && low(typeof p[1] === 'string' ? p[1] : JSON.stringify(p[1])).includes(low(a.has));
  const calls = method === 'wallet_sendCalls' ? (p[0] as { calls?: { to?: string }[] } | undefined)?.calls : undefined;
  return !!calls && calls.length === a.calls.length && calls.every((c, i) => sameCall(c, a.calls[i]));
}

type Fn = (...a: never[]) => void;
interface Events {
  on(event: string, fn: Fn): unknown;
}
interface Session {
  topic: string;
  peer?: { metadata?: { name?: string; redirect?: { native?: string; universal?: string } } };
  sessionConfig?: { disableDeepLink?: boolean };
  namespaces?: Record<string, { accounts?: string[] }>;
}
/** The parts of @walletconnect/ethereum-provider used here. */
export interface WcProvider {
  session?: Session;
  /** Follows an account change the wallet only announces, which leaves the session as it was. */
  accounts?: string[];
  request(args: { method: string; params?: unknown }, ...rest: unknown[]): Promise<unknown>;
  signer: {
    session?: unknown;
    client: {
      request(args: { topic: string; request?: { method: string; params?: unknown } }): Promise<unknown>;
      session: { keys: string[]; get(topic: string): Session; update(topic: string, next: Partial<Session>): Promise<void> };
      core: { relayer: { events: Events; connected: boolean; connecting?: boolean; reconnectInProgress?: boolean; restartTransport(): Promise<void> }; history: { events: Events } };
    };
  };
}
export interface WalletAsk {
  kind: AskKind;
  /** The wallet's own name, '' when it gave none. */
  wallet: string;
  /** There is an app on this device to open. */
  canOpen: boolean;
  open(): void;
  cancel(): void;
}
export interface AskPage {
  onPhone: boolean;
  hidden(): boolean;
  onChange(fn: () => void): void;
  open(url: string): void;
}

const SWITCH = 'wallet_switchEthereumChain';
/** Only what the person has to answer in the wallet; reads and quiet questions pass. */
const ASKS = /^(eth_send|eth_sign|personal_sign$|wallet_(send|addEthereumChain|switchEthereumChain|watchAsset|grant|request))/;
const MONEY = /^(eth_sendTransaction|wallet_sendTransaction|wallet_sendCalls)$/;

function kindOf(method: string, params: unknown): AskKind {
  if (!MONEY.test(method)) return 'other';
  const data = ((params as { data?: string }[] | undefined)?.[0]?.data ?? '').toLowerCase();
  if (!data.startsWith('0x095ea7b3')) return 'trade';
  return /^0x095ea7b3[0-9a-f]{64}0{64}/.test(data) ? 'revoke' : 'approve';
}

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

type Answer = { value: unknown } | { error: unknown };
interface Call {
  method: string;
  params: unknown;
  id: number | null;
  shown: boolean;
  /** Cancelled, or its panel is gone: it is never shown or opened again. */
  gone: boolean;
  /** The relay has it. */
  taken: boolean;
  answered: boolean;
  /** Passed on to the wallet's connection. */
  switching?: boolean;
  /** The page was hidden since it was asked. */
  away: boolean;
  /** Who asked (`claim`), so that only its own requests go with it. */
  owner: unknown;
  onAnswer(r: Answer): void;
  canOpen(): boolean;
  openOnce(): void;
  ask: WalletAsk;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createWalletAsk(page: AskPage) {
  /** Every request without an answer yet, a cancelled one too: it can still be signed. */
  const calls: Call[] = [];
  let shown: WalletAsk | null = null;
  const heard = new Set<() => void>();
  const tell = () => {
    shown = calls.findLast((c) => c.shown)?.ask ?? null;
    heard.forEach((fn) => fn());
  };
  const relayers = new Set<() => void>();
  /** The next request waits for it, a few seconds at most. */
  let renewing: Promise<unknown> | null = null;
  const seen = new WeakSet<WcProvider>();
  /** Who asks next, kept apart for a network switch: the header can ask for one between a panel's claim and its trade reaching us. */
  const owner: Record<'switch' | 'other', unknown> = { switch: null, other: null };
  /** The latest requests announced with what they are (`claim`'s `asked`). One reaches us a moment after its claim, and another panel
   *  can have claimed by then: whose it is goes by its contents first, and only then by who asked last. */
  const announced: { by: unknown; asked: Asked }[] = [];
  const ownerOf = (method: string, params: unknown): unknown => {
    if (/EthereumChain$/.test(method)) return owner.switch;
    return (announced.findLast((a) => isAsked(a.asked, method, params)) ?? { by: owner.other }).by;
  };
  /** Panels that are gone: nothing they still had on its way here goes out. */
  const left = new WeakSet<object>();
  const isGone = (by: unknown) => typeof by === 'object' && by !== null && left.has(by);

  const dead = new WeakMap<WcProvider, Set<() => void>>();

  /** `onDead`: its session is gone, so the site should say it isn't connected. */
  function follow(provider: WcProvider, onDead?: () => void) {
    if (onDead) dead.set(provider, (dead.get(provider) ?? new Set()).add(onDead));
    if (seen.has(provider)) return; // Rainbow, Trust, OKX and Zerion share one on desktop
    seen.add(provider);
    const client = provider.signer.client;
    const { relayer, history } = client.core;
    const forward = provider.request.bind(provider);

    // The library (sign-client 2.21) sets this on a disconnect and clears it only in a timer that a restart never starts. While it is
    // set, the page can send after the next restart but hears nothing. A connection that is up is not reconnecting any more.
    relayer.events.on('relayer_connect', () => void (relayer.reconnectInProgress = false));
    // Only one that looks open: the library opens a closed one again by itself, and a restart in the middle of that loses its answers
    // (`connecting`: its socket can be up before it listens again).
    const renew = () => {
      if (!provider.session || !relayer.connected || relayer.connecting || renewing) return;
      renewing = Promise.race([relayer.restartTransport().catch(() => {}), sleep(RENEW_MS)]).finally(() => (renewing = null));
    };
    relayers.add(renew);

    const askClient = client.request.bind(client);
    client.request = async (args) => {
      const config = client.session.keys.includes(args.topic) ? client.session.get(args.topic).sessionConfig : undefined;
      if (client.session.keys.includes(args.topic) && !config?.disableDeepLink) {
        await client.session.update(args.topic, { sessionConfig: { ...config, disableDeepLink: true } });
      }
      const asked = args.request;
      const call =
        calls.find((c) => c.id === null && c.params === asked?.params) ??
        (asked?.method === SWITCH ? calls.find((c) => c.id === null && !c.switching && c.method === SWITCH) : undefined);
      if (call) {
        // The library makes new params for a network switch, and passes switches on in the order they were asked.
        call.params = asked!.params;
        call.switching = true;
        if (call.gone) throw new WalletStopError('unsent'); // its panel closed on the way here
      }
      return askClient(args);
    };

    history.events.on('history_created', (r: { id: number; request?: { method?: string; params?: { request?: { method?: string; params?: unknown } } } }) => {
      if (r.request?.method !== 'wc_sessionRequest') return;
      // The library passes the very same `params` along (a switch's new ones are noted in client.request). One cancelled before it was written down can
      // still be written down later, so the method alone would give its place to the wrong request.
      const asked = r.request.params?.request;
      const call = calls.find((c) => c.id === null && c.method === asked?.method && c.params === asked.params);
      if (!call) return;
      call.id = r.id;
      call.shown = !call.gone; // a switch too: this one the wallet has to approve
      call.ask = { ...call.ask, canOpen: call.canOpen() }; // a new object, so the button hears of it
      setTimeout(call.openOnce, OPEN_MS);
      tell();
    });
    history.events.on('history_updated', (r: { id: number; response?: { result?: unknown; error?: unknown } }) => {
      if (!r.response) return;
      calls.find((c) => c.id === r.id)?.onAnswer(r.response.error === undefined ? { value: r.response.result } : { error: r.response.error });
    });
    relayer.events.on('relayer_publish', (m: { tag?: number; tvf?: { correlationId?: number } }) => {
      const call = m.tag === REQUEST_TAG && calls.find((c) => c.id !== null && c.id === m.tvf?.correlationId);
      if (!call) return;
      call.taken = true;
      call.openOnce();
    });

    /** wagmi takes any error of a network switch for a missing network, and asks to add it at once. */
    let switchEnded: { at: number; error: unknown } | null = null;

    const ask = async (args: { method: string; params?: unknown }, rest: unknown[]): Promise<unknown> => {
      const kind = kindOf(args.method, args.params);
      const link = (id: number | null) => {
        let saved: string | null = null;
        try {
          saved = localStorage.getItem('WALLETCONNECT_DEEPLINK_CHOICE');
        } catch {
          // Blocked storage.
        }
        return walletLink(provider.session, id, page.onPhone, saved);
      };
      const open = () => {
        const url = link(call.id);
        if (url) page.open(url);
      };
      let opened = false;
      let answer = (_: Answer) => {};
      const answered = new Promise<Answer>((resolve) => (answer = resolve));
      let stop = () => {};
      const stopped = new Promise<'stopped'>((resolve) => (stop = () => resolve('stopped')));
      const call: Call = {
        method: args.method,
        params: args.params,
        id: null,
        gone: false,
        shown: args.method !== SWITCH, // most switches the library does by itself, at once
        taken: false,
        answered: false,
        away: false,
        owner: ownerOf(args.method, args.params),
        onAnswer: (r) => {
          call.answered = true;
          drop();
          answer(r);
        },
        canOpen: () => link(call.id) !== null,
        openOnce: () => {
          if (opened || !call.shown || call.answered || page.hidden()) return;
          opened = true;
          open();
        },
        ask: {
          kind,
          wallet: provider.session?.peer?.metadata?.name?.trim().replace(/ (mobile|wallet)$/i, '') ?? '',
          canOpen: false, // not before the request is written down: the wallet would open with nothing to sign
          open: () => {
            opened = true;
            open();
          },
          cancel: () => {
            stop();
            // It may be the connection that is dead: the next try gets a new one.
            if (!call.taken || call.away) renew();
          },
        },
      };
      const drop = () => {
        const at = calls.indexOf(call);
        if (at >= 0) calls.splice(at, 1);
        tell();
      };
      const hide = () => {
        call.gone = true;
        call.shown = false;
        setTimeout(drop, FORGET_MS);
        tell();
      };
      const late = new Promise<`0x${string}` | null>((resolve) => {
        void answered.then((r) => {
          if (!('value' in r)) return;
          const hash = args.method !== 'wallet_sendCalls' && typeof r.value === 'string' && /^0x[0-9a-f]{64}$/i.test(r.value);
          resolve(hash ? (r.value as `0x${string}`) : null);
        });
      });
      const declined = new Promise<void>((resolve) => void answered.then((r) => 'error' in r && resolve()));
      const ended = (why: 'stopped' | 'expired' | 'unsent' | 'early' | 'lost') => new WalletStopError(why, kind, kind === 'other' ? null : late, declined);

      if (isGone(call.owner)) throw ended('unsent'); // its panel closed after its own check, on the way here
      const session = provider.session;
      if (session && !client.session.keys.includes(session.topic)) {
        // The library has dropped the session (it lasts a week) without a word, and every request would fail for no clear reason.
        setTimeout(() => {
          provider.signer.session = undefined; // or connecting again first tries to end it, and fails
          dead.get(provider)?.forEach((fn) => fn());
        }, 0);
        throw ended('lost');
      }
      const askedAt = Date.now();
      calls.push(call);
      tell();
      if (renewing) {
        // The panel checked the page and the account just before this wait, so both are looked at again after it.
        const accounts = () => JSON.stringify([provider.session?.topic, provider.session?.namespaces?.eip155?.accounts, provider.accounts]);
        const before = accounts();
        const cancelled = await Promise.race([stopped, renewing]);
        if (cancelled === 'stopped' || call.gone || accounts() !== before) {
          drop();
          throw ended(cancelled === 'stopped' ? 'early' : 'unsent');
        }
      }
      const got = await Promise.race([
        forward(args, ...rest).then(
          (value) => ({ value }),
          // Only the relay's confirmation is missing after a minute: the wallet can have it all the same, so the wait goes on.
          (error: unknown) => (call.id !== null && /failed to publish/i.test((error as Error)?.message ?? '') ? sleep(EXPIRY_MS - (Date.now() - askedAt)).then(() => ({ error })) : { error }),
        ),
        answered.then((r) => sleep(ANSWER_MS).then(() => r)),
        stopped,
      ]);
      if (got === 'stopped') {
        hide(); // still in `calls`: it can be signed late
        throw ended('stopped');
      }
      if ('value' in got) {
        drop();
        return got.value;
      }
      // Ended by the library, not by the wallet's answer (expired, not published, the session ended): it may still be signed there.
      if (call.id !== null && !call.answered) {
        hide();
        throw ended('expired');
      }
      drop();
      throw got.error;
    };

    provider.request = (args, ...rest) => {
      const was = switchEnded;
      switchEnded = null;
      if (was && args.method === 'wallet_addEthereumChain' && Date.now() - was.at < 1000) return Promise.reject(was.error);
      if (!ASKS.test(args.method)) return forward(args, ...rest);
      const run = ask(args, rest);
      if (args.method === SWITCH) run.catch((error) => error instanceof WalletStopError && (switchEnded = { at: Date.now(), error }));
      return run;
    };
  }

  let hiddenAt: number | null = null;
  page.onChange(() => {
    if (page.hidden()) {
      hiddenAt ??= Date.now();
      calls.forEach((c) => (c.away = true));
    } else if (hiddenAt !== null) {
      if (Date.now() - hiddenAt >= LONG_AWAY_MS && !calls.some((c) => c.shown)) relayers.forEach((renew) => renew());
      hiddenAt = null;
      // It may be signed already, and the page can't hear it. Nobody waits for this: the buttons stay as they are.
      // One cancelled or left too: it can have been signed. And not only what the relay confirmed: on the owner's iPhone those confirmations are what stopped coming.
      const open = calls.filter((c) => c.id !== null);
      if (open.length) setTimeout(() => !page.hidden() && open.some((c) => calls.includes(c) && !c.answered) && relayers.forEach((renew) => renew()), NO_ANSWER_MS);
    }
  });

  return {
    follow,
    subscribe: (fn: () => void) => {
      heard.add(fn);
      return () => void heard.delete(fn);
    },
    shown: () => shown,
    /** Right before asking: the requests (or network switches) from here on are this one's. `asked`: what it is, so that it is known
     *  as this one's whoever claims next. */
    claim: (by: unknown, what: 'switch' | 'other' = 'other', asked?: Asked) => {
      if (typeof by === 'object' && by !== null) left.delete(by);
      owner[what] = by;
      if (!asked) return;
      announced.push({ by, asked });
      if (announced.length > 50) announced.shift();
    },
    /** `by` is gone: its requests can still be answered, but no other panel's button may stand for them. */
    hide: (by: unknown) => {
      if (typeof by === 'object' && by !== null) left.add(by);
      // wagmi asks for Base again before every signature, unclaimed: the next panel's must not be taken for this one's and refused.
      if (owner.switch === by) owner.switch = null;
      calls.forEach((c) => {
        if (c.owner !== by) return;
        c.gone = true;
        c.shown = false;
        // As after Cancel. One not written down yet stays: it is what keeps the library from still sending it.
        setTimeout(() => {
          if (c.id !== null && calls.includes(c)) calls.splice(calls.indexOf(c), 1);
        }, FORGET_MS);
      });
      tell();
    },
  };
}

export const walletAsk = createWalletAsk({
  onPhone: typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent),
  hidden: () => document.visibilityState === 'hidden',
  onChange: (fn) => {
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', fn);
  },
  // As WalletConnect does: an app's own address in this tab, a web address in a new one.
  open: (url) => void window.open(url, /^https?:/i.test(url) ? '_blank' : '_self', 'noreferrer noopener'),
});

/** On the site's wagmi config: every WalletConnect connector's provider, once it exists. */
export function followWalletConnect(connectors: readonly { type: string; getProvider(args?: never): Promise<unknown>; onDisconnect(error?: Error): void }[]) {
  for (const connector of connectors) {
    if (connector.type !== 'walletConnect') continue;
    void connector.getProvider().then((p) => p && walletAsk.follow(p as WcProvider, () => connector.onDisconnect()), () => {});
  }
}
