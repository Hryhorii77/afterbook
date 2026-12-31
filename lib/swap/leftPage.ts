import { walletStopOf } from '../wallet/walletStop';

// A buy or sale whose panel is gone (Back, a link, another stock picked) stops before its next wallet request: the person
// could no longer see what they would be signing (2026-12-24). The wallet steps check it (useSwapWallet.ts); a basket then
// says in a notification what went through and what didn't, since its own progress list left with the page.

/** Stopped because the panel is no longer on screen. */
export class LeftPageError extends Error {
  /** Where the notification links: by default Portfolio's list of what the swap router may still spend. `open`: the wallet may still
   *  sign what was left, so nothing has failed. `from`: the error it stands for, so a late signature is still told; not its `cause`,
   *  which would make this read as that error. */
  constructor(message: string, readonly href = '/portfolio#approvals', readonly open = false, readonly from?: unknown) {
    super(message);
  }
}

/** Something that went wrong after the person signed: never a decline, whatever words its message holds ("rejected" by a server). */
export class AfterSigningError extends Error {
  /** Where the notification links, when there is something to look at (the transaction). */
  constructor(message: string, readonly href?: string) {
    super(message);
  }
}

/** A wallet request that ended without a clear decline (a dropped connection, an expired request): it may still have gone out. */
const UNSURE = 'If your wallet shows a transaction for this, it may still go through: check there before trying again.';

/** A wallet's own words for a no. Narrower than "rejected": a node or a server rejects things too, and that is no decline. */
const WALLET_SAID_NO =
  /\buser (has )?(rejected|denied|declined|refused|cancell?ed|disapproved)\b|\b(rejected|denied|declined|cancell?ed) by (the )?user\b|^(the )?((request|transaction|signature|signing) )?(was )?(rejected|denied|declined)\.?$/i;

/** Whether a wallet request ended because the person said no, rather than for a reason that leaves its outcome open. A wallet
 *  that sends no standard code gets viem's "An unknown RPC error occurred." with its own words only in the details or the
 *  cause, so those are read too (never the full message, which also quotes the request). */
export function isDecline(e: unknown): boolean {
  if (e instanceof AfterSigningError || e instanceof LeftPageError || walletStopOf(e)) return false;
  type Said = { name?: string; code?: unknown; shortMessage?: string; message?: string; details?: string; cause?: unknown };
  const top = e as Said | null;
  if (/reject|denied/i.test(top?.shortMessage ?? top?.message ?? '')) return true;
  let at = top;
  for (let depth = 0; at && typeof at === 'object' && depth < 10; depth++) {
    // 4001: EIP-1193's "user rejected"; 5000: WalletConnect's.
    if (at.name === 'UserRejectedRequestError' || at.code === 4001 || at.code === 5000) return true;
    if ([at.shortMessage ?? at.message, at.details].some((t) => typeof t === 'string' && WALLET_SAID_NO.test(t.trim()))) return true;
    at = at.cause as Said | null;
  }
  return false;
}

/** Whether the wallet certainly has nothing open from this error: a no, or an end before it was asked. */
export const nothingOpen = (e: unknown) => e instanceof LeftPageError || isDecline(e) || ['unsent', 'early', 'lost'].includes(walletStopOf(e)?.kind ?? '');

/** For any wallet step: one transaction may already be signed (an approval), this one was never asked for. */
export const LEFT_PAGE = 'This panel was closed before this step, so your wallet wasn’t asked for it and it wasn’t sent. Any approval you already signed stays until it is used or revoked.';

/** The same for Portfolio's Revoke, which has no earlier approval of its own to mention. */
export const LEFT_REVOKE = 'This panel was closed before your wallet was asked, so nothing was sent and the router’s approval is unchanged. Try again to revoke it.';

/** Whether the wallet has this transaction and may still sign it, though nobody waits for it here any more. */
export const openInWallet = (e: unknown) => ['stopped', 'expired'].includes(walletStopOf(e)?.kind ?? '');

/** Why a basket run ended, for `leftBasketText`; null when it was the leaving itself. `what` is the step ("the approval", "NVDAc"). */
export function stopReason(e: unknown, what: string): string | null {
  if (e instanceof LeftPageError) return null;
  if (openInWallet(e)) return `Your wallet may still show the request for ${what}, and signing it there still sends it. If you already signed it, check your wallet’s activity`;
  const msg = walletStopOf(e)?.message ?? (e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? 'It failed';
  return isDecline(e) ? `You declined ${what} in your wallet` : msg;
}

/** A single swap left while its approval was confirming, whose outcome then couldn't be read. */
export const LEFT_APPROVAL_UNREAD = 'Nothing was swapped. Your approval was sent, but whether it went through couldn’t be read, so the router may still be approved to spend that amount: check Portfolio, where you can revoke it.';

/** A single swap that ended after its approval was mined and the person had left: the approval is still open. */
export const leftAfterApproval = (e: unknown) => {
  const why = stopReason(e, 'the swap');
  return `${why ? `${why.replace(/\.?$/, '.')} ` : ''}${openInWallet(e) ? 'The' : 'The swap wasn’t sent, but the'} approval you signed stays until it is used or revoked; you can revoke it on Portfolio.`;
};

/** An Aave action left part way. Its approval names Aave's spoke, which Portfolio's list (the swap router's) doesn't show. */
export function leftAaveText(r: { reason: string | null; nothing: string; approved: string | null; unread: boolean; unsure?: boolean; standing?: string | null }): string {
  return [
    r.reason ? r.reason.replace(/\.?$/, '.') : null,
    r.unsure ? UNSURE : r.nothing,
    r.approved && r.unread ? `Your approval was sent, but whether it went through couldn’t be read, so Aave may be approved to take ${r.approved}.` : null,
    r.approved && !r.unread ? `Aave is approved to take ${r.approved} for this.` : null,
    !r.approved && r.standing ? `Aave may still be able to take ${r.standing} under an approval you gave earlier; you can revoke it from your wallet.` : null,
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
  /** Asked for and not answered yet: the wallet may still sign it (the stock, or "the basket"). */
  open?: string | null;
  /** Why it ended, when it wasn't the leaving itself (a revert, a decline). */
  reason?: string | null;
  /** What the router may still spend, as text ("60 USDC"); null when nothing. */
  approved?: string | null;
  /** The stock whose approval couldn't be read, so it may be open. */
  approvalUnread?: string | null;
}): string {
  const word = r.side === 'buy' ? 'bought' : 'sold';
  // With nothing done at all, "Nothing was bought." already says it.
  const notDone = r.done.length || r.unknown || r.open ? r.notDone.filter((s) => s !== r.unknown && s !== r.open) : [];
  return [
    r.reason ? `${r.reason.replace(/\.?$/, '.')}` : null,
    r.done.length ? `You ${word} ${list(r.done)}.` : r.unknown || r.open ? null : `Nothing was ${word}.`,
    r.unknown ? `${r.unknown} was sent, but its outcome couldn’t be read: check your wallet activity.` : null,
    notDone.length ? `Not ${word}: ${list(notDone)}.` : null,
    r.approved ? `The router may still be approved to spend ${r.approved}; you can revoke it on Portfolio.` : null,
    r.approvalUnread ? `Whether the router can still spend your ${r.approvalUnread} couldn’t be read: check Portfolio.` : null,
  ]
    .filter(Boolean)
    .join(' ');
}
