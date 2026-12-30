// What the panel tells the WalletConnect guard about the request it makes next: its own "still on screen" check (the guard can
// hold a request for some seconds while it checks the connection, and asks again just before sending), and whether it is a trade
// the wallet's list never shows. `mustBeOnScreen` (useSwapWallet.ts) sets it right before each wallet call, so it is good for
// the one request that follows at once, and for nothing later. `askWithPanel` around that call keeps the two together however long
// it takes.
import { getTypesForEIP712Domain, serializeTypedData, stringToHex } from 'viem';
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
type Call = { to: string; data: string };
type About = { kind: 'switch' } | { kind: 'sign'; said: string } | { kind: 'calls'; calls: Call[] } | ({ kind: 'tx' } & Call);
/** A message or typed data to sign, written as viem sends it. */
export const signs = (message: string | { raw: string }): About => ({ kind: 'sign', said: typeof message === 'string' ? stringToHex(message) : message.raw });
export const signsTyped = ({ domain, types, primaryType, message }: { domain: object; types: object; primaryType: string; message: unknown }): About => ({
  kind: 'sign',
  said: serializeTypedData({ domain, message, primaryType, types: { EIP712Domain: getTypesForEIP712Domain({ domain }), ...types } } as unknown as Parameters<typeof serializeTypedData>[0]),
});
/** Only WalletConnect requests reach the guard: any other wallet's would never be taken from the list (walletRequests.ts sets it). */
let guarded = () => true;
export const carryOnlyWhen = (fn: () => boolean) => void (guarded = fn);
const carried: { asking: Asking; about: About }[] = [];
const KINDS: Record<string, About['kind']> = { eth_sendTransaction: 'tx', wallet_sendTransaction: 'tx', wallet_sendCalls: 'calls', wallet_switchEthereumChain: 'switch', wallet_addEthereumChain: 'switch' };
const matches = (about: About, args: { method: string; params?: unknown }) => {
  if (about.kind !== (KINDS[args.method] ?? 'sign')) return false;
  if (about.kind === 'switch') return true;
  const params = Array.isArray(args.params) ? (args.params as unknown[]) : [];
  if (about.kind === 'sign') return params.some((p) => typeof p === 'string' && p.toLowerCase() === about.said.toLowerCase());
  // The start of the data: the Builder Code comes after.
  const same = (call: Partial<Call> | undefined, want: Call) => call?.to?.toLowerCase() === want.to.toLowerCase() && !!call.data?.toLowerCase().startsWith(want.data.toLowerCase());
  if (about.kind === 'tx') return same(params[0] as Partial<Call>, about);
  const sent = (params[0] as { calls?: Partial<Call>[] } | undefined)?.calls ?? [];
  return sent.length === about.calls.length && about.calls.every((c, i) => same(sent[i], c));
};
export async function askWithPanel<T>(about: About, request: () => Promise<T>): Promise<T> {
  const mine = next;
  next = null;
  if (!mine || !guarded()) return request();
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
  const network = KINDS[args.method] === 'switch';
  // A network question belongs to the newest one waiting, whatever that asks for (below); a switch that hung must not answer it.
  const at = network ? (carried.at(-1)?.about.kind === 'switch' ? carried.length - 1 : -1) : carried.findLastIndex((c) => matches(c.about, args));
  if (at >= 0) return carried.splice(at, 1)[0].asking;
  if (refused) return refused;
  // The library asks for the network by itself on the way to a trade (when the wallet's session has ended): it is that panel's, whose
  // own request is still to come.
  if (network && carried.length) return { here: carried[carried.length - 1].asking.here };
  const was = next;
  next = null;
  return was && Date.now() - was.at < FOLLOWS_MS ? was : null;
}
