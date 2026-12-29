import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Plan task 29: a swap whose report failed for good must stop counting as "on its way" on History, while Home still
// knows a trade may be missing (`open`).
describe('this tab’s swap reports', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('one logged leaves; one that fails three times stays open and is named as missed', async () => {
    let ok = true;
    vi.stubGlobal('fetch', async () => new Response('{}', { status: ok ? 200 : 503 }));
    const { logSwapHash, swapReports } = await import('../app/components/swap/swapClient');
    await logSwapHash('0xa');
    expect(swapReports.get()).toEqual({ open: 0, missed: [], logged: 1 });
    ok = false;
    const second = logSwapHash('0xb');
    await vi.advanceTimersByTimeAsync(9_000);
    expect(swapReports.get()).toEqual({ open: 1, missed: [], logged: 1 });
    await vi.advanceTimersByTimeAsync(7_000);
    await second;
    expect(swapReports.get()).toEqual({ open: 1, missed: ['0xb'], logged: 1 });
  });
});
