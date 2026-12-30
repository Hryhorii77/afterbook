// The panel's own "still on screen" check, handed to the WalletConnect guard: it can hold a request for some seconds while it
// checks the connection, and asks again just before sending. `mustBeOnScreen` (useSwapWallet.ts) sets it right before each
// wallet call, so it is good for the one request that follows at once, and for nothing later.
const FOLLOWS_MS = 5_000;
let next: { here: () => boolean; at: number } | null = null;

export const askingFrom = (here: () => boolean) => void (next = { here, at: Date.now() });
export function takeStillHere(): () => boolean {
  const was = next;
  next = null;
  return was && Date.now() - was.at < FOLLOWS_MS ? was.here : () => true;
}
