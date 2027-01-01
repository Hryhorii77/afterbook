import { describe, expect, it } from 'vitest';
import { makeRoom, type Toast } from '../app/components/notifications/notify';
import { LEFT_PAGE, LeftPageError, leftAfterApproval, leftBasketText, openInWallet, stopReason } from '../lib/swap/leftPage';
import { WalletStopError } from '../lib/wallet/walletStop';

describe('what a basket says after the person left it', () => {
  it('names what was bought, what was not, and the open approval', () => {
    expect(leftBasketText({ side: 'buy', done: ['NVDAc'], notDone: ['AAPLc', 'METAc'], approved: '60 USDC' })).toBe(
      'You bought NVDAc. Not bought: AAPLc, METAc. The router may still be approved to spend 60 USDC; you can revoke it on Portfolio.',
    );
  });
  it('says nothing was sold only when that is known', () => {
    expect(leftBasketText({ side: 'sell', done: [], notDone: ['NVDAc'] })).toBe('Nothing was sold.');
    const unknown = leftBasketText({ side: 'sell', done: [], unknown: 'NVDAc', notDone: ['NVDAc', 'AAPLc'] });
    expect(unknown).toContain('NVDAc was sent, but its outcome couldn’t be read');
    expect(unknown).toContain('Not sold: AAPLc.');
    expect(unknown).not.toMatch(/Nothing was sold/);
  });
  it('gives the reason first when something else ended it', () => {
    expect(leftBasketText({ side: 'buy', done: ['NVDAc'], notDone: ['AAPLc'], reason: 'You declined AAPLc in your wallet' })).toBe(
      'You declined AAPLc in your wallet. You bought NVDAc. Not bought: AAPLc.',
    );
  });
  it('says an approval may be open when it could not be read', () => {
    expect(leftBasketText({ side: 'sell', done: ['NVDAc'], notDone: ['AAPLc'], approvalUnread: 'AAPLc' })).toContain('Whether the router can still spend your AAPLc couldn’t be read');
  });
  it('says nothing was bought and what an approval left open, when it ended there', () => {
    const at = (e: unknown, approved: string | null) => leftBasketText({ side: 'buy', done: [], notDone: ['NVDAc'], reason: stopReason(e, 'the approval'), approved });
    expect(at(new Error('User rejected the request.'), null)).toBe('You declined the approval in your wallet. Nothing was bought.');
    expect(at(new Error('Timed out.'), '100 USDC')).toBe('Timed out. Nothing was bought. The router may still be approved to spend 100 USDC; you can revoke it on Portfolio.');
    expect(at(new LeftPageError(LEFT_PAGE), null)).toBe('Nothing was bought.');
  });
  it('says the approval is open when a single swap is declined after leaving', () => {
    expect(leftAfterApproval(new Error('User rejected the request.'))).toMatch(/^You declined the swap in your wallet\. The swap wasn’t sent, but the approval you signed stays/);
  });
  it('never says nothing was sent when something was, nor that a request still open in the wallet has ended', () => {
    const left = new LeftPageError(LEFT_PAGE);
    const open = new WalletStopError('expired', 'trade');
    const at = (e: unknown, done: string[]) => leftBasketText({ side: 'buy', done, notDone: ['AAPLc', 'METAc'], open: openInWallet(e) ? 'AAPLc' : null, reason: stopReason(e, 'AAPLc'), approved: '60 USDC' });
    expect(at(left, ['NVDAc'])).toBe('You bought NVDAc. Not bought: AAPLc, METAc. The router may still be approved to spend 60 USDC; you can revoke it on Portfolio.');
    expect(at(open, [])).toBe('Your wallet may still show the request for AAPLc, and signing it there still sends it. If you already signed it, check your wallet’s activity. Not bought: METAc. The router may still be approved to spend 60 USDC; you can revoke it on Portfolio.');
    expect(leftAfterApproval(left)).toMatch(/^The swap wasn’t sent, but the approval you signed stays/);
    expect(leftAfterApproval(open)).toMatch(/^Your wallet may still show the request for the swap, and signing it there still sends it\. If you already signed it, check your wallet’s activity\. The approval you signed stays/);
  });
  it('is not read as a decline in the wallet (useTxRun matches these words)', () => {
    expect(LEFT_PAGE).not.toMatch(/reject|denied/i);
  });
});

describe('notifications that stay', () => {
  const t = (id: number, stay = false): Toast => ({ id, stay, kind: 'tx', tone: 'info', title: String(id) });
  const ids = (l: Toast[]) => makeRoom(l).map((x) => x.id);
  it('are not pushed out by newer ones', () => {
    expect(ids([t(1, true), t(2), t(3), t(4)])).toEqual([1, 3, 4]);
    const three = [t(1, true), t(2, true), t(3, true)];
    expect(ids([...three, { ...t(4), kind: 'activity' }])).toEqual([1, 2, 3]);
    expect(ids([...three, t(4)])).toEqual([1, 2, 3, 4]);
    expect(ids([...three, t(4), { ...t(5), kind: 'activity' }])).toEqual([1, 2, 3, 4]);
    expect(ids([...three, t(4), t(5, true)])).toEqual([1, 2, 3, 5]);
    expect(ids([t(1), t(2)])).toEqual([1, 2]);
  });
});
