import { describe, expect, it } from 'vitest';
import { makeRoom, type Toast } from '../app/components/notifications/notify';
import { LEFT_PAGE, leftBasketText } from '../lib/swap/leftPage';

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
  it('is not read as a decline in the wallet (useTxRun matches these words)', () => {
    expect(LEFT_PAGE).not.toMatch(/reject|denied/i);
  });
});

describe('notifications that stay', () => {
  const t = (id: number, stay = false): Toast => ({ id, stay, kind: 'tx', tone: 'info', title: String(id) });
  const ids = (l: Toast[]) => makeRoom(l).map((x) => x.id);
  it('are not pushed out by newer ones', () => {
    expect(ids([t(1, true), t(2), t(3), t(4)])).toEqual([1, 3, 4]);
    expect(ids([t(1, true), t(2, true), t(3, true), t(4)])).toEqual([2, 3, 4]);
    expect(ids([t(1), t(2)])).toEqual([1, 2]);
  });
});
