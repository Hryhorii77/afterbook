import { useEffect, useRef, useSyncExternalStore } from 'react';

// Borrow and Lend are on one page (/borrow). While one of them is working, the other can't start or go away: a wallet's request is
// shown on the button of the panel that is busy, so there must be only one. Taken at once in the tap, not when React draws next, so
// two quick taps can't start both.
type Turn = { of: 'borrow' | 'lend' };
let working: Turn | null = null;
const heard = new Set<() => void>();
const set = (next: Turn | null) => {
  working = next;
  heard.forEach((fn) => fn());
};
const subscribe = (fn: () => void) => {
  heard.add(fn);
  return () => void heard.delete(fn);
};

export function takeTurn(of: Turn['of']): (() => void) | null {
  if (working) return null;
  const mine: Turn = { of };
  set(mine);
  return () => {
    if (working === mine) set(null);
  };
}

/** True while the other panel is working. */
export function useOtherWorking(me: Turn['of']): boolean {
  const now = useSyncExternalStore(subscribe, () => working, () => null);
  return now !== null && now.of !== me;
}

/** `run`, but only while neither panel is working; the turn also ends when this panel goes. */
export function useTurns(me: Turn['of'], run: (label: string, fn: () => Promise<void>) => Promise<void>) {
  const over = useRef<(() => void) | null>(null);
  useEffect(() => () => over.current?.(), []);
  return async (label: string, fn: () => Promise<void>) => {
    const done = takeTurn(me);
    if (!done) return;
    over.current = done;
    try {
      await run(label, fn);
    } finally {
      done();
    }
  };
}
