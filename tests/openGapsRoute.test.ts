// The paid open-gaps route (2026-12-18): read-only, from the daily key and the cached tape; 503 (never charged) before
// the first day's data.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const fx = vi.hoisted(() => ({ saved: null as unknown, tape: null as unknown, tapeHangs: false }));
vi.mock('@x402/next', () => ({ withX402: (h: unknown) => h }));
vi.mock('../lib/server/x402', () => ({
  x402Configured: true,
  getX402Server: () => ({}),
  X402_PAYOUT_ADDRESS: '0x0000000000000000000000000000000000000001',
  X402_NETWORK: 'eip155:8453',
  X402_PRICE_PREMIUM: '$0.05',
}));
vi.mock('../lib/market/openGapsStore', async (orig) => ({ ...(await orig<object>()), getOpenGaps: async () => fx.saved }));
vi.mock('../lib/market/tape', () => ({ getTape: () => (fx.tapeHangs ? new Promise(() => {}) : Promise.resolve(fx.tape)) }));

import { GET } from '../app/api/v1/x402/open-gaps/route';
import { liveRows } from '../lib/market/openGapsStore';

let ip = 0;
const call = (q: string) => GET(new NextRequest(`https://afterbook.app/api/v1/x402/open-gaps${q}`, { headers: { 'x-forwarded-for': `198.18.0.${++ip}` } }));
const sum = { opens: 2, calls: 2, sameDirectionPct: 100, medianFollowedPct30: 120, medianAbsCallBp: 90, medianAbsGapAt30Bp: 4 };
const summary = { all: sum, overnight: sum, weekend: sum, holiday: { ...sum, opens: 0, calls: 0 } };
const open = { date: '2026-12-16', after: 'overnight', call: { ts: 1, gapBp: 90, thinPool: false }, stockMove30Bp: 100, stockMove90Bp: 80, followedPct30: 111.1, gapAt30Bp: 4, gapAt90Bp: 2 };

beforeEach(() => {
  fx.saved = { at: 5, since: 1, pooled: summary, stocks: { NVDAc: { opens: [open], summary } } };
  fx.tapeHangs = false;
  fx.tape = { rows: [{ symbol: 'NVDAc', basisBp: 142.34, cashPriceType: 'after-hours', cashStale: false, thinPool: false }] };
});

describe('/api/v1/x402/open-gaps', () => {
  it("one stock: its opens, summary and the live gap, with the note", async () => {
    const res = await call('?symbol=nvdac');
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b).toMatchObject({ symbol: 'NVDAc', since: 1, computedAt: 5, now: { gapBp: 142.3, against: 'after-hours', stale: false, thinPool: false }, summary, opens: [open] });
    expect(b.note).toMatch(/not a forecast/);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
  it('no symbol: every stock’s summary and the pooled one, no opens list', async () => {
    const b = await (await call('')).json();
    expect(b.pooled).toEqual(summary);
    expect(b.stocks).toEqual([{ symbol: 'NVDAc', now: expect.objectContaining({ gapBp: 142.3 }), noPriceReason: null, summary }]);
    expect(b.opens).toBeUndefined();
  });
  it('a stock with no opens yet answers an empty list; the tape failing leaves now null', async () => {
    fx.tape = null;
    const b = await (await call('?symbol=TSLAc')).json();
    expect(b).toMatchObject({ symbol: 'TSLAc', now: null, summary: null, opens: [] });
  });
  it('rows carried over from a failed build are not the gap now', async () => {
    fx.tape = { ...(fx.tape as object), error: 'live fetch failed, showing last known values' } as never;
    expect((await (await call('?symbol=NVDAc')).json()).now).toBeNull();
  });
  it('refuses an unknown symbol or parameter (400), and answers 503 before the first day’s data (neither is charged)', async () => {
    expect((await call('?symbol=NOPE')).status).toBe(400);
    expect((await call('?symbol=NVDAc&days=7')).status).toBe(400);
    fx.saved = null;
    expect((await call('?symbol=NVDAc')).status).toBe(503);
  });
  it('the live part gives up on a tape that hangs, and leaves no timer behind when it answers', async () => {
    vi.useFakeTimers();
    try {
      fx.tapeHangs = true;
      const late = liveRows(3000);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await late).toBeNull();
      fx.tapeHangs = false;
      expect(await liveRows(3000)).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
