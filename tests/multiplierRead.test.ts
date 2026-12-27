import { describe, expect, it } from 'vitest';
import { readPoolState } from '../lib/market/quote';
import { getStock } from '../lib/stocks/tokens';

// multiplier() (shares per token) is asked once more when only it failed; 1.0 is assumed, and said to be, only after that.
const ok = (result: unknown) => ({ status: 'success', result });
const client = (first: unknown, again: () => Promise<bigint>) => {
  let asked = 0;
  return {
    asked: () => asked,
    multicall: async () => [ok([BigInt(1), 0]), ok(BigInt(1)), first, ok(BigInt(1)), ok(BigInt(1)), ok(BigInt(1)), ok(BigInt(1)), ok(500)],
    readContract: () => (asked++, again()),
  };
};
const read = async (c: ReturnType<typeof client>) => {
  const s = await readPoolState(getStock('SNDKc')!, c as never);
  return [s.multiplier, s.multiplierRead, c.asked()];
};
const failed = { status: 'failure', error: new Error('x') };

describe('shares per token', () => {
  it('is read once when it answers', async () => expect(await read(client(ok(BigInt(8e18)), async () => BigInt(1)))).toEqual([BigInt(8e18), true, 0]));
  it('is asked again when it fails', async () => expect(await read(client(failed, async () => BigInt(8e18)))).toEqual([BigInt(8e18), true, 1]));
  it('is assumed 1.0, and marked unread, when both fail', async () =>
    expect(await read(client(failed, async () => Promise.reject(new Error('x'))))).toEqual([BigInt(1e18), false, 1]));
});
