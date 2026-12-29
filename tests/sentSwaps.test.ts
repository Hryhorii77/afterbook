// A swap the wallet took is kept in the browser until it is logged or known to have failed, so a page dropped by the phone
// loses nothing: the next visit reports it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const W = '0xD4567f5103aec3730480640734C2bcD466Af14A1';
let box: Map<string, string>;
let answer: (hash: string) => { status: number; error?: string };
let asked: string[];
/** A page load: the modules start again, the browser's storage stays. */
const visit = async () => {
  vi.resetModules();
  return { ...(await import('../app/components/swap/swapClient')), ...(await import('../lib/swap/sentSwaps')) };
};
const sent = (id: string, kind: 'tx' | 'batch' = 'tx', ago = 0) => ({ id, kind, wallet: W, at: Date.now() - ago });
const noBatch = async () => ({ status: 'pending' });

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  box = new Map();
  asked = [];
  answer = () => ({ status: 200 });
  vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v), removeItem: (k: string) => void box.delete(k) });
  vi.stubGlobal('fetch', async (_: string, init: { body: string }) => {
    const { hash } = JSON.parse(init.body) as { hash: string };
    asked.push(hash);
    const { status, error } = answer(hash);
    return new Response(JSON.stringify({ error }), { status });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('sent swaps', () => {
  it('a page closed after signing: the next visit reports the swap, once, and then forgets it', async () => {
    (await visit()).swapSent(sent('0xa'));
    const next = await visit();
    await next.reportSentSwaps(undefined, noBatch);
    await next.reportSentSwaps(W, noBatch); // the wallet reconnects a moment later
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(['0xa']);
    expect(next.sentSwaps()).toEqual([]);
    expect(next.reportsOf(next.swapReports.get(), W)).toEqual({ sending: 0, missed: [], logged: 1 });
  });
  it('the page that sent it reports it itself: nothing is reported twice', async () => {
    const page = await visit();
    page.swapSent(sent('0xa'));
    await page.reportSentSwaps(W, noBatch);
    expect(asked).toEqual([]);
    await page.logSwapHash('0xa', W);
    expect(asked).toEqual(['0xa']);
    expect(page.sentSwaps()).toEqual([]);
  });
  it('a failed transaction is forgotten, and nothing says a trade is missing', async () => {
    (await visit()).swapSent(sent('0xa'));
    answer = () => ({ status: 422, error: 'transaction failed or pending' });
    const next = await visit();
    await next.reportSentSwaps(W, noBatch);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(next.sentSwaps()).toEqual([]);
    expect(next.swapReports.get()).toEqual([]);
  });
  it('no answer from the server keeps it for the visit after', async () => {
    (await visit()).swapSent(sent('0xa'));
    answer = () => ({ status: 503 });
    const next = await visit();
    await next.reportSentSwaps(W, noBatch);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(next.sentSwaps()).toHaveLength(1);
    expect(next.reportsOf(next.swapReports.get(), W).missed).toEqual(['0xa']);
  });
  it('sped up in the wallet: known by the hash that was mined; an old hash never found is given up after an hour', async () => {
    const page = await visit();
    page.swapSent(sent('0xold'));
    page.minedAs('0xold', ['0xnew']);
    expect(page.sentSwaps().map((s) => s.id)).toEqual(['0xnew']);
    page.forgetSent('0xnew');
    page.swapSent(sent('0xlost', 'tx', 61 * 60_000));
    answer = () => ({ status: 502, error: 'could not read the transaction yet' });
    const next = await visit();
    await next.reportSentSwaps(W, noBatch);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(next.sentSwaps()).toEqual([]);
    expect(next.swapReports.get()).toEqual([]);
  });
  it('a smart account’s batch waits for its own wallet, which gives the hash', async () => {
    (await visit()).swapSent(sent('batch-1', 'batch'));
    const next = await visit();
    const status = vi.fn(async () => ({ status: 'success', receipts: [{ transactionHash: '0xa' }] }));
    await next.reportSentSwaps(undefined, status);
    await next.reportSentSwaps('0x1111111111111111111111111111111111111111', status);
    expect(status).not.toHaveBeenCalled();
    await next.reportSentSwaps(W, status);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(['0xa']);
    expect(next.sentSwaps()).toEqual([]);
  });
  it('a batch mined just after the reload is followed until it is, and shown as on its way', async () => {
    (await visit()).swapSent(sent('batch-1', 'batch'));
    const next = await visit();
    let mined = false;
    await next.reportSentSwaps(W, async () => (mined ? { status: 'success', receipts: [{ transactionHash: '0xa' }] } : { status: 'pending' }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(next.reportsOf(next.swapReports.get(), W)).toEqual({ sending: 1, missed: [], logged: 0 });
    mined = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked).toEqual(['0xa']);
    expect(next.reportsOf(next.swapReports.get(), W)).toEqual({ sending: 0, missed: [], logged: 1 });
  });
  it('a wallet that never answers is not waited for past about two minutes', async () => {
    (await visit()).swapSent(sent('batch-1', 'batch'));
    const next = await visit();
    await next.reportSentSwaps(W, () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(next.reportsOf(next.swapReports.get(), W).sending).toBe(1);
    await vi.advanceTimersByTimeAsync(80_000);
    expect(next.swapReports.get()).toEqual([]);
    expect(next.sentSwaps()).toHaveLength(1);
  });
  it('sped up or cancelled while its page was gone: kept, but nothing says a trade is missing', async () => {
    (await visit()).swapSent(sent('0xold'));
    answer = () => ({ status: 502 });
    const next = await visit();
    await next.reportSentSwaps(W, noBatch);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(next.sentSwaps()).toHaveLength(1);
    expect(next.swapReports.get()).toEqual([]);
  });
  it('a batch that failed is forgotten; one still open is asked about again', async () => {
    (await visit()).swapSent(sent('batch-1', 'batch'));
    const next = await visit();
    await next.reportSentSwaps(W, noBatch);
    await vi.advanceTimersByTimeAsync(130_000);
    expect(next.sentSwaps()).toHaveLength(1);
    expect(next.swapReports.get()).toEqual([]);
    await next.reportSentSwaps(W, async () => ({ status: 'failure', receipts: [] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(next.sentSwaps()).toEqual([]);
    expect(asked).toEqual([]);
  });
  it('a wallet that can’t answer yet (still reconnecting) never makes a batch forgotten, however old', async () => {
    (await visit()).swapSent(sent('batch-1', 'batch', 90 * 60_000));
    const next = await visit();
    const status = vi.fn(() => Promise.reject(new Error('unknown batch')));
    await next.reportSentSwaps(W, status);
    expect(next.swapReports.get()).toEqual([]); // too old to be on its way: Home keeps showing the profit
    await vi.advanceTimersByTimeAsync(130_000);
    expect(status).toHaveBeenCalledTimes(1);
    expect(next.sentSwaps()).toHaveLength(1);
    await next.reportSentSwaps(W, async () => ({ status: 'success', receipts: [{ transactionHash: '0xa' }] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(['0xa']);
  });
  it('after three days it is really gone from the browser', async () => {
    (await visit()).swapSent(sent('0xa', 'tx', 4 * 24 * 60 * 60_000));
    (await visit()).sentSwaps();
    expect(box.has('afterbook-sent-swaps')).toBe(false);
  });
  it('something else in its place in storage is no swap', async () => {
    box.set('afterbook-sent-swaps', '[{"id":5},null]');
    expect((await visit()).sentSwaps()).toEqual([]);
    box.set('afterbook-sent-swaps', '{');
    expect((await visit()).sentSwaps()).toEqual([]);
  });
});
