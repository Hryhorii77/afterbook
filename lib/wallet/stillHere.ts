// What the panel tells the WalletConnect guard about the request it makes next: its own "still on screen" check (the guard can
// hold a request for some seconds while it checks the connection, and asks again just before sending), and whether it is a trade
// the wallet's list never shows. `mustBeOnScreen` (useSwapWallet.ts) sets it right before each wallet call, so it is good for
// the one request that follows at once, and for nothing later.
import type { RunOf } from '@/lib/agent/ruleStore';

const FOLLOWS_MS = 5_000;
export interface Asking {
  here: () => boolean;
  unlisted?: true;
  run?: RunOf;
}
/** A panel that can ask the wallet has just gone from the screen. */
const goneHeard = new Set<() => void>();
export const onPanelGone = (fn: () => void) => void goneHeard.add(fn);
export const panelGone = () => goneHeard.forEach((fn) => fn());

let next: (Asking & { at: number }) | null = null;

export const askingFrom = (here: () => boolean) => void (next = { here, at: Date.now() });
export const askingUnlisted = () => void (next && (next.unlisted = true));
export const askingForRun = (run: RunOf) => void (next && (next.run = run));
export function takeAsking(): Asking | null {
  const was = next;
  next = null;
  return was && Date.now() - was.at < FOLLOWS_MS ? was : null;
}
