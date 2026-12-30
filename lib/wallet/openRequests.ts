// Transactions asked of a WalletConnect wallet and not answered yet, kept in this browser: the wallet can still show one after
// a reload, "Stop waiting" or a new connection, and signing it next to a new one would trade twice (walletGuard.ts asks first).

import type { RunOf } from '@/lib/agent/ruleStore';

export interface OpenRequest {
  /** WalletConnect's id of the request: a late answer names it. */
  id: number;
  account: string;
  at: number;
  /** The account's transaction count just before asking, null when it couldn't be read: a higher one now means something went through. */
  count: number | null;
  /** The contract called, so a late swap can be put in History. */
  to?: string;
  /** A meme bought with USDC, which never comes into the wallet's list of trades. */
  unlisted?: true;
  /** A one-signature batch: the wallet answers with its own id for it, not a transaction. */
  batch?: true;
  /** The stock rule's run it buys for. */
  run?: RunOf;
  /** Not asked about any more, on the person's word; kept because the wallet can still sign it, also after a reload. */
  closed?: 'declined' | 'told';
  /** The wallet signed it after nobody waited any more. Kept until the next transaction, which is stopped once because of it. */
  went?: boolean;
}

export const OPEN_REQUESTS_KEY = 'afterbook-open-requests';
/** A swap expires onchain about 20 minutes after it is built; the wallet's own 5 minutes are not enough, it may ignore them. */
export const OPEN_FOR_MS = 25 * 60_000;

const isOpen = (r: Partial<OpenRequest> | null): r is OpenRequest =>
  !!r && typeof r.id === 'number' && typeof r.account === 'string' && typeof r.at === 'number' && (r.count === null || typeof r.count === 'number');

// Also in memory: private mode must not lose the check while the page is open.
let known: OpenRequest[] = [];
/** The last save was refused (full or blocked storage): what is stored is older than `known`. */
let unsaved = false;
function all(now: number): OpenRequest[] {
  let saved: OpenRequest[] = known;
  try {
    const raw = JSON.parse(localStorage.getItem(OPEN_REQUESTS_KEY) ?? 'null') as unknown;
    if (Array.isArray(raw) && !unsaved) saved = raw.filter(isOpen);
  } catch {
    // Blocked storage, or something else wrote there.
  }
  return saved.filter((r) => now - r.at < OPEN_FOR_MS);
}
function save(list: OpenRequest[]) {
  known = list;
  try {
    localStorage.setItem(OPEN_REQUESTS_KEY, JSON.stringify(list.slice(-20)));
    unsaved = false;
  } catch {
    unsaved = true;
    // `known` still has it.
  }
}

export const openRequestsOf = (account: string, now = Date.now()) => all(now).filter((r) => !r.closed && r.account === account.toLowerCase());
export const noteOpen = (r: OpenRequest, now = Date.now()) => save([...all(now).filter((x) => x.id !== r.id), { ...r, account: r.account.toLowerCase() }]);
/** Signed late: it stays on the list as gone through, also after "I rejected it", so the next transaction stops for it. One the
 *  person already said went through is only taken off. Null when it wasn't on the list. */
export function markWent(id: number, now = Date.now()): OpenRequest | null {
  const list = all(now);
  const was = list.find((r) => r.id === id && !r.went) ?? null;
  if (!was) return null;
  const { closed, ...rest } = was;
  save(closed === 'told' ? list.filter((r) => r !== was) : list.map((r) => (r === was ? { ...rest, went: true } : r)));
  return was;
}
/** The person said what became of it. */
export const closeOnWord = (id: number, closed: 'declined' | 'told', now = Date.now()) => save(all(now).map((r) => (r.id === id ? { ...r, closed } : r)));
/** Takes it off the list; null when it wasn't on it. */
export function closeOpen(id: number, now = Date.now()): OpenRequest | null {
  const list = all(now);
  const was = list.find((r) => r.id === id) ?? null;
  if (was) save(list.filter((r) => r.id !== id));
  return was;
}
