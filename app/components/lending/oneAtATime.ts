import { useEffect, useSyncExternalStore } from 'react';

// Borrow and Lend are on one page (/borrow). While one of them is working, the other can't start or go away: a wallet's request is
// shown on the button of the panel that is busy, so there must be only one.
let working: string | null = null;
const heard = new Set<() => void>();
const set = (next: string | null) => {
  working = next;
  heard.forEach((fn) => fn());
};
const subscribe = (fn: () => void) => {
  heard.add(fn);
  return () => void heard.delete(fn);
};

/** True while the other panel is working. `busy`: this one is. */
export function useOtherWorking(me: 'borrow' | 'lend', busy: boolean): boolean {
  const now = useSyncExternalStore(subscribe, () => working, () => null);
  useEffect(() => {
    if (!busy) return;
    set(me);
    return () => void (working === me && set(null));
  }, [me, busy]);
  return now !== null && now !== me;
}
