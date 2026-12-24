// A buy or sale whose panel is gone (Back, a link, another stock picked) stops before its next wallet request: the person
// could no longer see what they would be signing (2026-12-24). The wallet steps check it (useSwapWallet.ts); a basket then
// says in a notification what went through and what didn't, since its own progress list left with the page.

/** Stopped because the panel is no longer on screen. */
export class LeftPageError extends Error {}

/** For any wallet step: one transaction may already be signed (an approval), this one was never asked for. */
export const LEFT_PAGE = 'You left before this step, so your wallet wasn’t asked for it and it wasn’t sent. An approval you already signed stays until it is used or revoked.';

const list = (symbols: string[]) => symbols.join(', ');

/** What a basket run did, for a person who left it part way. */
export function leftBasketText(r: {
  side: 'buy' | 'sell';
  done: string[];
  /** Sent, but its outcome couldn't be read: it may have gone through. */
  unknown?: string | null;
  notDone: string[];
  /** Why it ended, when it wasn't the leaving itself (a revert, a decline). */
  reason?: string | null;
  /** What the router may still spend, as text ("60 USDC"); null when nothing. */
  approved?: string | null;
  /** The stock whose approval couldn't be read, so it may be open. */
  approvalUnread?: string | null;
}): string {
  const word = r.side === 'buy' ? 'bought' : 'sold';
  // With nothing done at all, "Nothing was bought." already says it.
  const notDone = r.done.length || r.unknown ? r.notDone.filter((s) => s !== r.unknown) : [];
  return [
    r.reason ? `${r.reason.replace(/\.?$/, '.')}` : null,
    r.done.length ? `You ${word} ${list(r.done)}.` : r.unknown ? null : `Nothing was ${word}.`,
    r.unknown ? `${r.unknown} was sent, but its outcome couldn’t be read: check your wallet activity.` : null,
    notDone.length ? `Not ${word}: ${list(notDone)}.` : null,
    r.approved ? `The router may still be approved to spend ${r.approved}; you can revoke it on Portfolio.` : null,
    r.approvalUnread ? `Whether the router can still spend your ${r.approvalUnread} couldn’t be read: check Portfolio.` : null,
  ]
    .filter(Boolean)
    .join(' ');
}
