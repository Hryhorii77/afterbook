'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { WalletTrade } from '@/lib/swap/profit';
import { reportsOf, swapReports } from '../swap/swapClient';

// What Simple's Home and History share: the wallet's trades from the swap log (/api/simple/trades), and whether amounts are
// hidden.

const HIDE_KEY = 'afterbook-hide-money';

/** The eye on Home, which also hides History's amounts. Only ever used in the browser (SimpleHome waits for the wallet), so
 *  the saved choice can be read at once. */
export function useHiddenMoney() {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(HIDE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const hide = (h: boolean) => {
    setHidden(h);
    try {
      localStorage.setItem(HIDE_KEY, h ? '1' : '0');
    } catch {
      // private mode: for this visit only
    }
  };
  return [hidden, hide] as const;
}

/** Read again this long after the first answer, and then this long after that: a trade from another tab or device, or one
 *  still being reported when the page was reloaded, reaches the log a little later than the chain. */
const READ_AGAIN_MS = [15_000, 30_000];
/** A trade this recent explains a balance that just changed. */
const RECENT_MS = 120_000;

/** The wallet's trades through Afterbook. `held`: its stock balances as one text, null until all are read (or where they aren't, as on
 *  /history). `failed`: the
 *  trades couldn't be read. `stale`: they could before, but not the last time.
 *  `sending`, `missed`: this wallet's trades from this tab still being reported, or given up on. `rereading`: one was logged and the
 *  list is still being read again for it. `complete`: false when some are missing. `pending`: a trade may not be in the list yet. */
export function useWalletTrades(address: string | undefined, held: string | null) {
  const [got, setGot] = useState<{ address: string; trades: WalletTrade[]; complete: boolean; logged: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const reports = useSyncExternalStore(swapReports.subscribe, swapReports.get, swapReports.get);
  const own = reportsOf(reports, address);
  const [again, setAgain] = useState(0);
  /** How many of a wallet's trades logged from this tab every reread since has had its chance to show. */
  const [caughtUp, setCaughtUp] = useState<{ address: string; logged: number } | null>(null);
  /** The wallet whose stock balances changed with no trade seen for it yet. */
  const [unexplained, setUnexplained] = useState<string | null>(null);

  const before = useRef<{ address: string; held: string } | null>(null);
  useEffect(() => {
    if (!address || held === null) return;
    const changed = before.current?.address === address && before.current.held !== held;
    before.current = { address, held };
    if (!changed) return;
    setUnexplained(address);
    setAgain((n) => n + 1);
  }, [address, held]);
  useEffect(() => {
    const seen = () => document.visibilityState === 'visible' && setAgain((n) => n + 1);
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);

  useEffect(() => {
    if (!address) return;
    let off = false;
    let fails = 0;
    const waits = [...READ_AGAIN_MS];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const res = await fetch(`/api/simple/trades?address=${address}`).catch(() => null);
      const json = res?.ok ? ((await res.json().catch(() => null)) as { trades?: WalletTrade[]; complete?: boolean } | null) : null;
      if (off) return;
      const trades = json?.trades;
      setFailed(!trades);
      if (!trades) {
        timer = setTimeout(load, Math.min(60_000, 5000 * 2 ** fails++));
        return;
      }
      fails = 0;
      setGot({ address, trades, complete: json.complete === true, logged: own.logged });
      const wait = waits.shift();
      if (wait === undefined || trades.some((x) => Date.now() - x.at < RECENT_MS)) setUnexplained(null);
      if (wait !== undefined) timer = setTimeout(load, wait);
      else setCaughtUp({ address, logged: own.logged });
    };
    void load();
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [address, own.logged, again]);
  // A failed report whose trade the server found by itself since (siteSwapIndex.ts) is missing no more.
  const missed = own.missed.filter((hash) => !got?.trades.some((x) => x.hash.toLowerCase() === hash.toLowerCase()));
  // Never another account's trades, not even while its own are on the way.
  const mine = got && got.address === address ? got : null;
  return { trades: mine?.trades ?? null, complete: mine?.complete ?? false, failed: failed && !mine, stale: failed && !!mine, sending: own.sending > 0, missed, rereading: own.logged > 0 && (caughtUp?.address !== address || caughtUp?.logged !== own.logged), pending: own.sending > 0 || missed.length > 0 || (!!mine && mine.logged < own.logged) || failed || unexplained === address, reports };
}
