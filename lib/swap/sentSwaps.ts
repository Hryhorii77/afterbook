// Swaps a wallet has taken and the log hasn't confirmed yet, kept in this browser (2026-12-29): a phone can drop the page
// before a swap is mined and reported, so the next visit reports what is left (app/components/swap/SentSwaps.tsx).
// Bookkeeping only: nothing here is ever sent to a wallet. The server also finds such swaps by itself (siteSwapIndex.ts).

export interface SentSwap {
  /** The transaction's hash, or the wallet's own id of a one-signature batch, whose hash isn't known yet. */
  id: string;
  kind: 'tx' | 'batch';
  wallet: string;
  at: number;
  /** A meme bought with USDC: logged, but never in the wallet's list. */
  unlisted?: true;
}

const KEY = 'afterbook-sent-swaps';
const KEEP_MS = 3 * 24 * 60 * 60_000;
const MAX = 20;
/** Swaps expire onchain about 20 minutes after they are built: one still not found this long after it was sent never will be. */
export const LOST_AFTER_MS = 60 * 60_000;

const isSent = (s: Partial<SentSwap> | null): s is SentSwap => !!s && typeof s.id === 'string' && (s.kind === 'tx' || s.kind === 'batch') && typeof s.wallet === 'string' && typeof s.at === 'number';

export function sentSwaps(now = Date.now()): SentSwap[] {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    if (!Array.isArray(all)) return [];
    const kept = all.filter((s): s is SentSwap => isSent(s) && now - s.at < KEEP_MS);
    if (kept.length < all.length) save(kept);
    return kept;
  } catch {
    return []; // private mode, or something else wrote there
  }
}

function save(all: SentSwap[]) {
  try {
    if (all.length) localStorage.setItem(KEY, JSON.stringify(all.slice(-MAX)));
    else localStorage.removeItem(KEY);
  } catch {
    // private mode: only this page can report it
  }
}

export const noteSent = (swap: SentSwap) => save([...sentSwaps().filter((s) => s.id !== swap.id), swap]);

/** Logged, or known to have done nothing. */
export function forgetSent(id: string) {
  const all = sentSwaps();
  if (all.some((s) => s.id === id)) save(all.filter((s) => s.id !== id));
}

/** A batch, or a transaction the wallet sped up, is now known by the hashes that were mined. */
export function minedAs(id: string, hashes: readonly string[]) {
  const all = sentSwaps();
  const was = all.find((s) => s.id === id);
  if (was) save([...all.filter((s) => s.id !== id && !hashes.includes(s.id)), ...hashes.map((hash) => ({ ...was, id: hash, kind: 'tx' as const }))]);
}
