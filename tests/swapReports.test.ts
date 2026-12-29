import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Plan task 29: a swap whose report failed for good must stop counting as "on its way" on History, and one wallet's
// reports must not speak for another's.
describe('this tab’s swap reports', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('a report is its wallet’s only: on its way, then in the log, or missed after three tries', async () => {
    let ok = true;
    vi.stubGlobal('fetch', async () => new Response('{}', { status: ok ? 200 : 503 }));
    const { logSwapHash, reportsOf, swapReports } = await import('../app/components/swap/swapClient');
    const of = (address?: string) => reportsOf(swapReports.get(), address);
    const none = { sending: 0, missed: [], logged: 0 };
    await logSwapHash('0xa', '0xAbC');
    expect(of('0xaBc')).toEqual({ ...none, logged: 1 });
    ok = false;
    const second = logSwapHash('0xb', '0xabc');
    const meme = logSwapHash('0xc', null); // bought with USDC: never in anyone's list
    await vi.advanceTimersByTimeAsync(9_000);
    expect(of('0xabc')).toEqual({ sending: 1, missed: [], logged: 1 });
    await vi.advanceTimersByTimeAsync(7_000);
    await Promise.all([second, meme]);
    expect(of('0xabc')).toEqual({ sending: 0, missed: ['0xb'], logged: 1 });
    expect([of('0xdef'), of(undefined)]).toEqual([none, none]);
    expect(swapReports.get()).toHaveLength(3);
  });
});
