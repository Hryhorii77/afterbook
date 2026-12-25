import { describe, expect, it } from 'vitest';
import { askedStepOf, dismissAsked, onOpenSteps, openStep, signedStepOf } from '../lib/baskets/openSteps';

const A = '0xAbCdef0000000000000000000000000000000001';
const B = '0x0000000000000000000000000000000000000002';

describe('Basis Tilt steps still going on', () => {
  it('knows the wallet that asked, whatever the address case, and stops when the step ends', () => {
    const s = openStep(A, 'withdrawal');
    expect([askedStepOf(A.toLowerCase()), signedStepOf(A)]).toEqual(['withdrawal', null]);
    s.signed();
    expect([askedStepOf(A), signedStepOf(A.toLowerCase())]).toEqual([null, 'withdrawal']);
    expect([signedStepOf(B), signedStepOf(undefined)]).toEqual([null, null]);
    s.end();
    s.end();
    expect(signedStepOf(A)).toBeNull();
  });

  it('two steps of one wallet: the first to end does not unlock the other', () => {
    const one = openStep(A, 'deposit');
    one.signed();
    const two = openStep(A, 'withdrawal');
    two.signed();
    one.end();
    expect(signedStepOf(A)).toBe('withdrawal');
    two.end();
    expect(signedStepOf(A)).toBeNull();
  });

  it('a dismissed request that is signed after all locks again; a signed step can’t be dismissed', () => {
    const s = openStep(A, 'deposit');
    dismissAsked(A);
    expect(askedStepOf(A)).toBeNull();
    s.signed();
    dismissAsked(A);
    expect(signedStepOf(A)).toBe('deposit');
    s.end();
    expect(signedStepOf(A)).toBeNull();
  });

  it('tells listeners until they stop listening', () => {
    let told = 0;
    const off = onOpenSteps(() => told++);
    const s = openStep(B, 'deposit');
    s.end();
    expect(told).toBe(2);
    off();
    openStep(B, 'deposit').end();
    expect(told).toBe(2);
  });
});
