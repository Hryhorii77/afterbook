// Browser-side helpers shared by the swap panels (SwapPanel: one stock; BasketBuyPanel: a /build
// basket). No React and no wallet calls here: fetching our own /api/swap routes and formatting.
import { formatUnits } from 'viem';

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

// Reports a confirmed swap for the metrics; retried because the server's RPC can lag the wallet's. `account`: the wallet that
// made it, or null when its trades won't list it (a meme bought with USDC).
export async function logSwapHash(hash: string, account: string | null | undefined) {
  const report = { hash, wallet: account?.toLowerCase() ?? null };
  tellReport({ ...report, state: 'sending' });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await api('/api/swap/log', { body: { hash } });
      tellReport({ ...report, state: 'logged' });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  tellReport({ ...report, state: 'missed' });
}

// KyberSwap's venue ids ("aerodrome-cl-3", "sectorone-v20") as names a trader recognises.
export const venueNames = (venues: string[]) => {
  const named = new Set(venues.map((v) => (/aerodrome/i.test(v) ? 'Aerodrome' : /^aero/i.test(v) ? 'Aero' : /uniswap/i.test(v) ? 'Uniswap' : 'other Base pools')));
  return [...named].sort((a, b) => (a === 'other Base pools' ? 1 : b === 'other Base pools' ? -1 : a.localeCompare(b))).join(' and ');
};

export const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmt = (raw: string | bigint, decimals: number, max = 4) =>
  Number(formatUnits(BigInt(raw), decimals)).toLocaleString('en-US', { maximumFractionDigits: max });
