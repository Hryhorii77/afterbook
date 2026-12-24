// A buy or sale whose panel is gone (Back, a link, another stock picked) stops before its next wallet request: the person
// could no longer see what they would be signing (2026-12-24). The wallet steps check it (useSwapWallet.ts); a basket then
// says in a notification what went through and what didn't, since its own progress list left with the page.

/** Stopped because the panel is no longer on screen. */
export class LeftPageError extends Error {
  /** Where the notification links: by default Portfolio's list of what the swap router may still spend. */
  constructor(message: string, readonly href = '/portfolio#approvals') {
    super(message);
  }
}

/** Something that went wrong after the person signed: never a decline, whatever words its message holds ("rejected" by a server). */
export class AfterSigningError extends Error {}

/** A wallet request that ended without a clear decline (a dropped connection, an expired request): it may still have gone out. */
const UNSURE = 'If your wallet shows a transaction for this, it may still go through: check there before trying again.';

/** Whether a wallet request ended because the person said no, rather than for a reason that leaves its outcome open. */
export const isDecline = (e: unknown) => /reject|denied/i.test((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? '');

/** For any wallet step: one transaction may already be signed (an approval), this one was never asked for. */
export const LEFT_PAGE = 'This panel was closed before this step, so your wallet wasn’t asked for it and it wasn’t sent. Any approval you already signed stays until it is used or revoked.';

/** The same for Portfolio's Revoke, which has no earlier approval of its own to mention. */
export const LEFT_REVOKE = 'This panel was closed before your wallet was asked, so nothing was sent and the router’s approval is unchanged. Try again to revoke it.';

/** Why a basket run ended, for `leftBasketText`; null when it was the leaving itself. `what` is the step ("the approval", "NVDAc"). */
export function stopReason(e: unknown, what: string): string | null {
  if (e instanceof LeftPageError) return null;
  const msg = (e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? 'It failed';
  return /reject|denied/i.test(msg) ? `You declined ${what} in your wallet` : msg;
}

/** A single swap left while its approval was confirming, whose outcome then couldn't be read. */
export const LEFT_APPROVAL_UNREAD = 'Nothing was swapped. Your approval was sent, but whether it went through couldn’t be read, so the router may still be approved to spend that amount: check Portfolio, where you can revoke it.';

/** A single swap that ended after its approval was mined and the person had left: the approval is still open. */
export const leftAfterApproval = (e: unknown) =>
  `${stopReason(e, 'the swap')!.replace(/\.?$/, '.')} The swap wasn’t sent, but the approval you signed stays until it is used or revoked; you can revoke it on Portfolio.`;

/** An Aave action left part way. Its approval names Aave's spoke, which Portfolio's list (the swap router's) doesn't show. */
export function leftAaveText(r: { reason: string | null; nothing: string; approved: string | null; unread: boolean; unsure?: boolean }): string {
  return [
    r.reason ? r.reason.replace(/\.?$/, '.') : null,
    r.unsure ? UNSURE : r.nothing,
    r.approved && r.unread ? `Your approval was sent, but whether it went through couldn’t be read, so Aave may be approved to take ${r.approved}.` : null,
    r.approved && !r.unread ? `Aave is approved to take ${r.approved} for this.` : null,
    r.approved ? 'That approval stays until you use it here or revoke it from your wallet.' : null,
  ]
    .filter(Boolean)
    .join(' ');
}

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
