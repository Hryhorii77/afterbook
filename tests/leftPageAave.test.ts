import { beforeEach, describe, expect, it, vi } from 'vitest';

// Aave's two steps from a wallet that can't batch: what the wallet is asked, and what a person who left is told.
const { outcome } = vi.hoisted(() => ({ outcome: { value: 'ok' as 'ok' | 'reverted' | 'unknown' } }));
vi.mock('../app/components/swap/useSwapWallet', () => ({ ACCOUNT_CHANGED: 'account changed', TX_UNKNOWN: 'unknown outcome', BATCH_FAILED: 'batch failed', BATCH_UNKNOWN: 'batch unknown' }));
vi.mock('../lib/wallet/userOps', () => ({ userOpOutcome: () => outcome.value }));

import { sendAaveTwoSteps } from '../app/components/lending/aaveTwoSteps';
import { sendAaveOneSignature } from '../app/components/lending/aaveOneSignature';
import { AAVE_MAG7_SPOKE } from '../lib/lending/aaveBorrow';
import { AfterSigningError, LEFT_PAGE, LeftPageError, leftAaveText } from '../lib/swap/leftPage';
import { BUILDER_CODE_SUFFIX } from '../lib/wallet/builderCode';

const ACCOUNT = '0x1111111111111111111111111111111111111111' as const;
const TOKEN = '0x2222222222222222222222222222222222222222' as const;
const HREF = '/borrow#borrow-here';
/** The mined hash, not the one first sent (a wallet can speed a transaction up). */
const MINED = `0x${'cd'.repeat(32)}` as const;
let left = false;
let switched = false;
let asked: Record<string, unknown>[] = [];
let onAsk: (n: number) => void = () => {};
let onReceipt: (n: number) => void = () => {};
let receipts = 0;
const wallet = {
  hasLeft: () => left,
  mustBeOnScreen: () => {
    if (left) throw new LeftPageError(LEFT_PAGE);
  },
  mustBeSameAccount: () => {
    if (switched) throw new Error('account changed');
  },
};
const send = (approval = true, standing: string | null = null, recheck?: () => Promise<void>) =>
  sendAaveTwoSteps({
    recheck,
    wallet,
    client: { waitForTransactionReceipt: async () => (onReceipt(++receipts), { transactionHash: MINED }) } as never,
    address: ACCOUNT,
    write: (async (call: Record<string, unknown>) => {
      asked.push(call);
      onAsk(asked.length);
      return `0x${'ab'.repeat(32)}`;
    }) as never,
    approval: approval ? { token: TOKEN, amount: BigInt(5), symbol: 'NVDAc', text: '5 NVDAc' } : null,
    standing,
    call: { functionName: 'multicall', args: [[]] },
    reverted: 'It reverted.',
    nothing: 'Nothing was borrowed.',
    href: HREF,
    setBusy: () => {},
  });
const failure = async (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);
const declineAt = (n: number) => (i: number) => {
  if (i === n) throw new Error('User rejected the request.');
};

beforeEach(() => {
  left = false;
  switched = false;
  asked = [];
  receipts = 0;
  onAsk = () => {};
  onReceipt = () => {};
  outcome.value = 'ok';
});

describe('Aave in two steps', () => {
  it('approves exactly the amount for the spoke, then calls the spoke, both with the Builder Code', async () => {
    await send();
    expect(asked.map((c) => [c.functionName, c.address, c.dataSuffix, c.chainId])).toEqual([
      ['approve', TOKEN, BUILDER_CODE_SUFFIX, 8453],
      ['multicall', AAVE_MAG7_SPOKE, BUILDER_CODE_SUFFIX, 8453],
    ]);
    expect(asked[0].args).toEqual([AAVE_MAG7_SPOKE, BigInt(5)]);
  });
  it('checks again after the approval, and asks for nothing more when that check stops it', async () => {
    const stop = async () => {
      throw new Error('health too low');
    };
    expect((await failure(send(true, null, stop)))?.message).toBe('health too low');
    expect(asked.map((c) => c.functionName)).toEqual(['approve']);
    asked = [];
    await send(true, null, async () => {});
    expect(asked.map((c) => c.functionName)).toEqual(['approve', 'multicall']);
  });
  it('a check that fails after the person left says what a person who left is told', async () => {
    const e = await failure(send(true, null, async () => {
      left = true;
      throw new Error('health too low');
    }));
    expect(e).toBeInstanceOf(LeftPageError);
    expect(e?.message).toContain('Nothing was borrowed.');
    expect(asked).toHaveLength(1);
  });

  it('asks for no approval when none is needed', async () => {
    await send(false);
    expect(asked.map((c) => c.functionName)).toEqual(['multicall']);
  });

  it('left before the first request: nothing is asked', async () => {
    left = true;
    const e = await failure(send());
    expect(asked).toEqual([]);
    expect(e).toBeInstanceOf(LeftPageError);
    expect(e!.message).toBe('Nothing was borrowed.');
  });

  it('left with an earlier approval already covering it: that approval is named, and only then', async () => {
    left = true;
    expect((await failure(send(false, 'NVDAc')))!.message).toBe('Nothing was borrowed. Aave may still be able to take NVDAc under an approval you gave earlier; you can revoke it from your wallet.');
    // This run needed its own approval, which was never asked for: nothing is claimed about an earlier one.
    expect((await failure(send(true, 'NVDAc')))!.message).toBe('Nothing was borrowed.');
  });

  it('left while the approval confirms: the loan is never asked for, and the open approval is named', async () => {
    onReceipt = () => (left = true);
    const e = (await failure(send())) as LeftPageError;
    expect(asked.map((c) => c.functionName)).toEqual(['approve']);
    expect(e.message).toContain('Aave is approved to take 5 NVDAc');
    expect(e.message).not.toMatch(/router|Portfolio/);
    expect(e.href).toBe(HREF);
  });

  it('left, then declined the approval: nothing is approved', async () => {
    onAsk = (n) => ((left = true), declineAt(1)(n));
    expect((await failure(send()))!.message).toBe('You declined the approval in your wallet. Nothing was borrowed.');
  });

  it('left, then declined the loan: the approval is still named', async () => {
    onAsk = (n) => ((left = n === 2), declineAt(2)(n));
    expect((await failure(send()))!.message).toMatch(/^You declined the transaction in your wallet\. Nothing was borrowed\. Aave is approved to take 5 NVDAc/);
  });

  it('left with an approval whose outcome can’t be read: it may be open, never "nothing"', async () => {
    onReceipt = () => ((left = true), (outcome.value = 'unknown'));
    const e = await failure(send());
    expect(e!.message).toContain('couldn’t be read, so Aave may be approved to take 5 NVDAc');
    expect(asked).toHaveLength(1);
  });

  it('left with an approval known to have failed: nothing is approved, so none is named', async () => {
    onReceipt = () => ((left = true), (outcome.value = 'reverted'));
    expect((await failure(send()))!.message).toBe('The NVDAc approval reverted onchain. Nothing else was sent; only the network fee was paid.');
  });

  it('a call already signed is followed to its end after leaving', async () => {
    onAsk = (n) => void (left = n === 2);
    await expect(send()).resolves.toBe(MINED);
    outcome.value = 'unknown';
    left = false;
    asked = [];
    expect((await failure(send(false)))!.message).toBe('unknown outcome');
  });

  it('a receipt that can’t be read is unknown, never "stopped": for the call and for the approval', async () => {
    onReceipt = () => {
      left = true;
      throw new Error('request rejected by the node');
    };
    const call = await failure(send(false));
    expect(call).toBeInstanceOf(AfterSigningError);
    expect(call!.message).toBe('unknown outcome');
    left = false;
    expect((await failure(send()))!.message).toContain('Aave may be approved to take 5 NVDAc');
  });

  it('left, then the wallet request failed without a clear decline: it may still go through', async () => {
    onAsk = () => {
      left = true;
      throw new Error('Connection lost');
    };
    const e = await failure(send(false));
    expect(e!.message).toContain('it may still go through');
    expect(e!.message).not.toContain('Nothing was borrowed');
  });

  it('a call that reverted after a new approval says the approval is still there', async () => {
    onReceipt = (n) => n === 2 && (outcome.value = 'reverted');
    expect((await failure(send()))!.message).toBe('It reverted. Your approval of 5 NVDAc for Aave stays until it is used or revoked.');
  });

  it('switched account before the first request: nothing is asked', async () => {
    switched = true;
    expect((await failure(send()))!.message).toBe('account changed');
    expect((await failure(send(false)))!.message).toBe('account changed');
    expect(asked).toEqual([]);
  });

  it('switched account while the approval confirms: the loan is never asked for, and the first account’s approval is named', async () => {
    onReceipt = () => (switched = true);
    const e = await failure(send());
    expect(asked.map((c) => c.functionName)).toEqual(['approve']);
    expect(e!.message).toBe('Your wallet switched to another account or disconnected, so this stopped after the approval. Nothing was borrowed. Your approval of 5 NVDAc for Aave, from the first account, stays until that account uses or revokes it.');
  });

  it('a decline while on screen stays the plain decline', async () => {
    onAsk = declineAt(1);
    const e = await failure(send());
    expect(e).not.toBeInstanceOf(LeftPageError);
    expect(e!.message).toMatch(/rejected/);
  });
});

describe('Aave in one signature', () => {
  const one = (sendCheckedBatch: (c: unknown, k: unknown, signed: () => void) => Promise<string[]>) =>
    failure(sendAaveOneSignature({ wallet: { ...wallet, simulateSwapCalls: async () => 'ok', sendCheckedBatch } as never, reserves: [], spokeData: '0x', approval: null, reverted: 'It reverted.', wouldRevert: 'Would revert.', nothing: 'Nothing was borrowed.', href: HREF, setBusy: () => {} }));

  it('left before the signature: nothing happened, and no approval is claimed', async () => {
    left = true;
    const e = (await one(async () => (wallet.mustBeOnScreen(), []))) as LeftPageError;
    expect([e.message, e.href]).toEqual(['Nothing was borrowed.', HREF]);
  });

  it('left after signing: its own outcome is kept', async () => {
    left = true;
    const e = await one(async (_c, _k, signed) => {
      signed();
      throw new Error('batch unknown');
    });
    expect(e!.message).toBe('unknown outcome');
  });
});

it('never says both that an approval is open and that it is unread', () => {
  const t = leftAaveText({ reason: null, nothing: 'Nothing was lent.', approved: '100 USDC', unread: true });
  expect(t).toContain('may be approved');
  expect(t).not.toContain('is approved to take');
});
