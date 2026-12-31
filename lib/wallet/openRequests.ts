// Transactions asked of a WalletConnect wallet and not answered yet, kept in this browser: the wallet can still sign one after a
// reload, "Stop waiting" or a new connection, and it is then told, written down, and stops the next one once (walletGuard.ts).

import type { RunOf } from '@/lib/agent/ruleStore';

export interface OpenRequest {
  /** WalletConnect's id of the request: a late answer names it. */
  id: number;
  account: string;
  at: number;
  /** The contract called, so a late swap can be put in History. */
  to?: string;
  /** A meme bought with USDC, which never comes into the wallet's list of trades. */
  unlisted?: true;
  /** A one-signature batch: the wallet answers with its own id for it, not a transaction. */
  batch?: true;
  /** Only lets the router take a token: signed late, it changes nothing about the next trade. */
  approval?: true;
  /** An approval of nothing (Portfolio's Revoke): signed late it is told, since it is what the person wanted done. */
  revoke?: true;
  /** The stock rule's run it buys for. */
  run?: RunOf;
  /** The wallet signed it after nobody waited any more. Kept until the next transaction, which is stopped once because of it. */
  went?: boolean;
}

const OPEN_REQUESTS_KEY = 'afterbook-open-requests';
/** A swap expires onchain about 20 minutes after it is built; the wallet's own 5 minutes are not enough, it may ignore them. */
export const OPEN_FOR_MS = 25 * 60_000;

const isOpen = (r: Partial<OpenRequest> | null): r is OpenRequest =>
  !!r && typeof r.id === 'number' && typeof r.account === 'string' && typeof r.at === 'number';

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

export const openRequestsOf = (account: string, now = Date.now()) => all(now).filter((r) => r.account === account.toLowerCase());
export const noteOpen = (r: OpenRequest, now = Date.now()) => save([...all(now).filter((x) => x.id !== r.id), { ...r, account: r.account.toLowerCase() }]);
/** Signed late: it stays on the list as gone through, so the next transaction stops for it. Null when it wasn't on the list. */
export function markWent(id: number, now = Date.now()): OpenRequest | null {
  const list = all(now);
  const was = list.find((r) => r.id === id && !r.went) ?? null;
  if (was) save(list.map((r) => (r === was ? { ...r, went: true } : r)));
  return was;
}
/** Takes it off the list; null when it wasn't on it. */
export function closeOpen(id: number, now = Date.now()): OpenRequest | null {
  const list = all(now);
  const was = list.find((r) => r.id === id) ?? null;
  if (was) save(list.filter((r) => r.id !== id));
  return was;
}
