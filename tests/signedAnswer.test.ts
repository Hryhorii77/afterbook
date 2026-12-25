import { describe, expect, it } from 'vitest';
import { errorResponse } from '@/lib/baskets/guard';
import { GliderError } from '@/lib/baskets/glider';
import { signedFailureText } from '@/lib/baskets/signedAnswer';

describe('signedFailureText', () => {
  it('shows our own words for a clear refusal, 503 before Glider included', () => {
    expect(signedFailureText('withdrawal', 400, 'message is required')).toBe('Your withdrawal was not accepted: message is required');
    expect(signedFailureText('withdrawal', 503, 'rate limiter unavailable')).toBe('Your withdrawal was not accepted: rate limiter unavailable');
  });
  it.each([[undefined, 'Failed to fetch'], [500, 'unexpected error'], [502, 'x'], [504, undefined], [503, undefined]])('%s may have been accepted', (status, said) => {
    expect(signedFailureText('withdrawal', status, said)).toMatch(/whether it was accepted couldn’t be read/);
  });
  it('Glider’s own 503 never reaches the browser as one', () => {
    expect(errorResponse(new GliderError(503, null, 'upstream')).status).toBe(502);
  });
});
