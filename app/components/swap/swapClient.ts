// Browser-side helpers shared by the swap panels (SwapPanel: one stock; BasketBuyPanel: a /build
// basket). No React and no wallet calls here: fetching our own /api/swap routes, reporting swaps, and formatting.
import { formatUnits } from 'viem';
import { forgetSent, LOST_AFTER_MS, minedAs, noteSent, sentSwaps, type SentSwap } from '@/lib/swap/sentSwaps';

export async function api<T>(path: string, init?: { body: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init ? 'POST' : 'GET',
    headers: init ? { 'content-type': 'application/json' } : undefined,
    body: init ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `request failed (${res.status})`);
  return json as T;
}

// This tab's reports, from every panel, for Simple's Home and History. Kept outside the pages: someone can open Home before a
// report is through.
export interface SwapReport {
  hash: string;
  /** The wallet whose trades it will be listed in; null for one that never is (a meme bought with USDC). */
  wallet: string | null;
  /** `sending`: still being reported. `missed`: given up on, so it may never be in the log. */
  state: 'sending' | 'missed' | 'logged';
}
let reports: readonly SwapReport[] = [];
const listeners = new Set<() => void>();
function tellReport(report: SwapReport) {
  reports = [...reports.filter((r) => r.hash !== report.hash), report];
  listeners.forEach((heard) => heard());
}
const dropReport = (hash: string) => {
  reports = reports.filter((r) => r.hash !== hash);
  listeners.forEach((heard) => heard());
};
export const swapReports = {
  subscribe: (heard: () => void) => {
    listeners.add(heard);
    return () => void listeners.delete(heard);
  },
  get: () => reports,
};

/** One wallet's reports. */
export function reportsOf(all: readonly SwapReport[], address: string | undefined) {
  const own = address ? all.filter((r) => r.wallet === address.toLowerCase()) : [];
  const of = (state: SwapReport['state']) => own.filter((r) => r.state === state).map((r) => r.hash);
  return { sending: of('sending').length, missed: of('missed'), logged: of('logged').length };
}

/** 'refused': the server read the transaction and it isn't a swap to log. 'failed': that is because it reverted.
 *  'unread': the server couldn't find it. 'later': the server or the network didn't answer. */
type Answer = 'logged' | 'refused' | 'failed' | 'unread' | 'later';
async function askToLog(hash: string): Promise<Answer> {
  try {
    const res = await fetch('/api/swap/log', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hash }) });
    if (res.ok) return 'logged';
    if (res.status === 502) return 'unread';
    if (res.status !== 422) return 'later';
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    return error?.startsWith('transaction failed') ? 'failed' : 'refused';
  } catch {
    return 'later';
  }
}

// Reports a confirmed swap for the metrics; retried because the server's RPC can lag the wallet's. `account`: the wallet that
// made it, or null when its trades won't list it (a meme bought with USDC). `sentAt`: an earlier page's swap (reportSentSwaps),
// whose outcome isn't known here.
export async function logSwapHash(hash: string, account: string | null | undefined, sentAt?: number) {
  const report = { hash, wallet: account?.toLowerCase() ?? null };
  tellReport({ ...report, state: 'sending' });
  let answer: Answer = 'later';
  for (let attempt = 0; attempt < 3; attempt++) {
    answer = await askToLog(hash);
    if (answer === 'logged') {
      forgetSent(hash);
      tellReport({ ...report, state: 'logged' });
      return;
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  // Never mined (sped up under another hash, or dropped): the server finds the one that was.
  const lost = answer === 'unread' && sentAt !== undefined && Date.now() - sentAt > LOST_AFTER_MS;
  // Anything else is tried again on the next visit.
  if (lost || answer === 'failed' || answer === 'refused') forgetSent(hash);
  // Nothing was traded, so nothing is missing from the list. An earlier page's hash the chain doesn't know may be a swap sped up
  // or cancelled since: its trade, if there is one, comes into the list under its own hash (siteSwapIndex.ts).
  if (answer === 'failed' || (answer === 'unread' && sentAt !== undefined)) dropReport(hash);
  else tellReport({ ...report, state: 'missed' });
}

/** What this page sent or already took up: its own run reports it. */
const here = new Set<string>();
/** A wallet took a swap: kept until it is logged or known to have failed. */
export function swapSent(swap: SentSwap) {
  here.add(swap.id);
  noteSent(swap);
}

/** Reports the swaps an earlier page left. A one-signature batch is known only to the wallet that sent it, so it waits until that
 *  one is connected (`statusOf`: the wallet's own answer for its id). */
export async function reportSentSwaps(address: string | undefined, statusOf: StatusOf) {
  for (const swap of sentSwaps()) {
    if (here.has(swap.id)) continue;
    const list = swap.unlisted ? null : swap.wallet;
    if (swap.kind === 'tx') {
      here.add(swap.id);
      void logSwapHash(swap.id, list, swap.at);
      continue;
    }
    if (swap.wallet.toLowerCase() !== address?.toLowerCase()) continue;
    here.add(swap.id);
    void followBatch(swap, list, statusOf);
  }
}

type StatusOf = (id: string) => Promise<{ status?: string; receipts?: readonly { transactionHash: string }[] }>;
/** A batch still being mined when its page went away: asked about for up to two minutes, shown as on its way meanwhile. Over an
 *  hour old it can't be on its way any more, and the server has found it if it was mined: asked about once, showing nothing. */
async function followBatch(swap: SentSwap, list: string | null, statusOf: StatusOf) {
  const old = Date.now() - swap.at > LOST_AFTER_MS;
  if (!old) tellReport({ hash: swap.id, wallet: list?.toLowerCase() ?? null, state: 'sending' });
  // By the clock, and never waiting long for one answer: a wallet app in the background may not answer at all.
  const until = Date.now() + (old ? 0 : 120_000);
  for (let first = true; first || Date.now() < until; first = false) {
    if (!first) await new Promise((r) => setTimeout(r, 5000));
    const answer = await Promise.race([statusOf(swap.id).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
    const hashes = [...new Set(answer?.receipts?.map((r) => r.transactionHash) ?? [])];
    if (answer?.status === 'success' && hashes.length) {
      minedAs(swap.id, hashes);
      for (const hash of hashes) {
        here.add(hash);
        void logSwapHash(hash, list, swap.at);
      }
      dropReport(swap.id);
      return;
    }
    if (answer?.status === 'failure' || (answer && Date.now() - swap.at > LOST_AFTER_MS)) {
      forgetSent(swap.id);
      dropReport(swap.id);
      return;
    }
  }
  // Still open, or the wallet didn't answer: the next visit asks again.
  dropReport(swap.id);
  here.delete(swap.id);
}

// KyberSwap's venue ids ("aerodrome-cl-3", "sectorone-v20") as names a trader recognises.
export const venueNames = (venues: string[]) => {
  const named = new Set(venues.map((v) => (/aerodrome/i.test(v) ? 'Aerodrome' : /^aero/i.test(v) ? 'Aero' : /uniswap/i.test(v) ? 'Uniswap' : 'other Base pools')));
  return [...named].sort((a, b) => (a === 'other Base pools' ? 1 : b === 'other Base pools' ? -1 : a.localeCompare(b))).join(' and ');
};

export const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmt = (raw: string | bigint, decimals: number, max = 4) =>
  Number(formatUnits(BigInt(raw), decimals)).toLocaleString('en-US', { maximumFractionDigits: max });
