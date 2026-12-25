import { describe, expect, it } from 'vitest';
import { beginSignedStep, onSignedSteps, signedStepOf } from '../lib/baskets/signedSteps';

const A = '0xAbCdef0000000000000000000000000000000001';
const B = '0x0000000000000000000000000000000000000002';

describe('signed Basis Tilt steps still running', () => {
  it('locks only the wallet that signed, whatever the address case, until the step ends', () => {
    let told = 0;
    const off = onSignedSteps(() => told++);
    const end = beginSignedStep(A, 'withdrawal');
    expect(signedStepOf(A.toLowerCase())).toBe('withdrawal');
    expect(signedStepOf(B)).toBeNull();
    expect(signedStepOf(undefined)).toBeNull();
    end();
    end();
    expect(signedStepOf(A)).toBeNull();
    expect(told).toBe(2);
    off();
    beginSignedStep(B, 'deposit')();
    expect(told).toBe(2);
  });
});
