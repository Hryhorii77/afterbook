// What the panel tells the WalletConnect guard about the request it makes next: its own "still on screen" check (the guard can
// hold a request for some seconds while it checks the connection, and asks again just before sending), and whether it is a trade
// the wallet's list never shows. `mustBeOnScreen` (useSwapWallet.ts) sets it right before each wallet call, so it is good for
// the one request that follows at once, and for nothing later. `askWithPanel` around that call keeps the two together however long
// it takes.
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
/** Requests on their way to the wallet with the panel that made them: wagmi and viem can take many seconds before the wallet's
 *  provider hears of one, and the panel may be gone by then. Found again by what is asked for, never by the order: another wallet's
 *  unanswered request, or a switch the library makes by itself, never reaches the guard and must not speak for a later one. */
type About = { kind: 'calls' | 'sign' | 'switch' } | { kind: 'tx'; to: string; data: string };
const carried: { asking: Asking; about: About }[] = [];
const KINDS: Record<string, About['kind']> = { eth_sendTransaction: 'tx', wallet_sendTransaction: 'tx', wallet_sendCalls: 'calls', wallet_switchEthereumChain: 'switch', wallet_addEthereumChain: 'switch' };
const matches = (about: About, args: { method: string; params?: unknown }) => {
  if (about.kind !== (KINDS[args.method] ?? 'sign')) return false;
  if (about.kind !== 'tx') return true;
  const tx = (args.params as { to?: string; data?: string }[] | undefined)?.[0];
  // The start of it: the Builder Code comes after.
  return tx?.to?.toLowerCase() === about.to.toLowerCase() && !!tx.data?.toLowerCase().startsWith(about.data.toLowerCase());
};
export async function askWithPanel<T>(about: About, request: () => Promise<T>): Promise<T> {
  const mine = next;
  next = null;
  if (!mine) return request();
  const entry = { asking: mine, about };
  carried.push(entry);
  try {
    return await request();
  } finally {
    const at = carried.indexOf(entry); // never reached the guard: it must not speak for a later request
    if (at >= 0) carried.splice(at, 1);
  }
}
/** Who asks for this. `refused`: whose request the wallet just refused, when this is the library asking the same in another way. */
export function takeAsking(args: { method: string; params?: unknown }, refused: Asking | null = null): Asking | null {
  if (refused && args.method === 'wallet_addEthereumChain') return refused;
  const at = carried.findLastIndex((c) => matches(c.about, args));
  if (at >= 0) return carried.splice(at, 1)[0].asking;
  if (refused) return refused;
  // The library asks for the network by itself on the way to a trade (when the wallet's session has ended): it is that panel's, whose
  // own request is still to come.
  if (KINDS[args.method] === 'switch' && carried.length) return { here: carried[carried.length - 1].asking.here };
  const was = next;
  next = null;
  return was && Date.now() - was.at < FOLLOWS_MS ? was : null;
}
