// The paid lp-range route says when the earnings date is unknown, instead of a bare null (2026-12-21).
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const fx = vi.hoisted(() => ({ usdc: 500_000, next: { date: null, checkedOn: null } as { date: string | null; checkedOn: string | null } }));
vi.mock('@x402/next', () => ({ withX402: (h: unknown) => h }));
vi.mock('../lib/server/x402', () => ({ x402Configured: true, getX402Server: () => ({}), X402_PAYOUT_ADDRESS: '0x0000000000000000000000000000000000000001', X402_NETWORK: 'eip155:8453', X402_PRICE_PREMIUM: '$0.05' }));
vi.mock('../lib/stocks/earningsDates', () => ({ nextEarnings: () => fx.next }));
vi.mock('../lib/market/quote', () => ({ getCachedPoolState: async () => ({ multiplier: 1n }), midPriceUsd: () => 100, poolDepth: () => ({ usdcUsd: fx.usdc, stockShares: fx.usdc / 100, totalUsd: fx.usdc * 2 }), tickForPriceUsd: (p: number) => Math.round(p) }));
vi.mock('../lib/market/volatility', () => ({ getPriceHistory: async () => [], computeInRangeBounds: () => ({ lowUsd: 90, highUsd: 110, sigma: 0.3 }) }));

import { GET } from '../app/api/v1/x402/lp-range/route';
import { rangeEarnings } from '../lib/lp/rangeEarnings';
import { PAID } from '../lib/agent/agentDirectory';
import { X402_DISCOVERY, x402Path, type X402Route } from '../lib/server/x402Routes';

let ip = 0;
const call = async (next: typeof fx.next, days = 7) => {
  fx.next = next;
  const res = await GET(new NextRequest(`https://afterbook.app/api/v1/x402/lp-range?symbol=NVDAc&holdingDays=${days}`, { headers: { 'x-forwarded-for': `198.18.1.${++ip}` } }));
  expect(res.status).toBe(200);
  return res.json();
};
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe('/api/v1/x402/lp-range and earnings', () => {
  it('no announced date: says so, with the day of the check, and does not widen', async () => {
    const b = await call({ date: null, checkedOn: '2026-12-21' });
    expect(b).toMatchObject({ nextEarningsDate: null, earningsCheckedOn: '2026-12-21', earningsStatus: 'none-found', earningsAdjustmentApplied: false });
    expect(b.earningsNote).toMatch(/No announced date found for NVDA's next earnings report \(checked 2026-12-21.*may fall inside your 7-day window/);
    expect(b.recommendedRange).toMatchObject({ lowUsd: 90 });
  });
  it('an index fund has no report: not-applicable, never "a report may fall inside"', async () => {
    fx.next = { date: null, checkedOn: null };
    const res = await GET(new NextRequest('https://afterbook.app/api/v1/x402/lp-range?symbol=IVVc', { headers: { 'x-forwarded-for': `198.18.1.${++ip}` } }));
    const b = await res.json();
    expect(b).toMatchObject({ nextEarningsDate: null, earningsStatus: 'not-applicable', earningsAdjustmentApplied: false });
    expect(b.earningsNote).not.toMatch(/may fall inside|our last check/);
  });
  it('a known date inside the window widens; outside it does not', async () => {
    const inside = await call({ date: inDays(3), checkedOn: '2026-12-21' });
    expect(inside).toMatchObject({ earningsStatus: 'announced', earningsAdjustmentApplied: true });
    expect(inside.recommendedRange.lowUsd).toBeLessThan(90);
    expect(inside.earningsNote).toMatch(/so the range is widened\.$/);
    const outside = await call({ date: inDays(30), checkedOn: '2026-12-21' });
    expect(outside).toMatchObject({ earningsStatus: 'announced', earningsAdjustmentApplied: false });
    expect(outside.earningsNote).toMatch(/so the range is not widened\.$/);
  });
  it('counts the window in New York days: its last day and the evening of a report are inside', () => {
    const at = (date: string, days: number, iso: string) => rangeEarnings('X', { date, checkedOn: '2027-01-10' }, days, Date.parse(iso)).earningsAdjustmentApplied;
    expect(at('2027-01-13', 1, '2027-01-12T15:00:00Z')).toBe(true);
    expect(at('2027-01-19', 7, '2027-01-12T15:00:00Z')).toBe(true);
    expect(at('2027-01-20', 7, '2027-01-12T15:00:00Z')).toBe(false);
    // 19:30 in New York on the report day, already the next day in UTC.
    expect(at('2027-01-21', 7, '2027-01-22T00:30:00Z')).toBe(true);
    // Past New York's midnight it is over.
    expect(at('2027-01-21', 7, '2027-01-22T06:00:00Z')).toBe(false);
  });
  it('a check that is too old: unconfirmed, and a date we had still widens', () => {
    const now = Date.parse('2027-01-10T12:00:00Z');
    expect(rangeEarnings('NVDA', { date: null, checkedOn: null }, 7, now)).toMatchObject({ earningsStatus: 'unconfirmed', earningsAdjustmentApplied: false, earningsNote: expect.stringMatching(/^Couldn't confirm/) });
    expect(rangeEarnings('INFY', { date: '2027-01-13', checkedOn: null }, 7, now)).toMatchObject({ earningsStatus: 'unconfirmed', earningsAdjustmentApplied: true, earningsNote: expect.stringMatching(/too old to confirm it.*is widened\.$/) });
  });
});

describe('the order agents see the paid routes in', () => {
  it('puts the routes no free tool covers first, the same in every list', () => {
    const routes = PAID.map((p) => p.route);
    expect(routes.slice(0, 3)).toEqual(['open-gaps', 'lp-range', 'liquidation-capacity'].map((r) => `/api/v1/x402/${r}`));
    expect((Object.keys(X402_DISCOVERY) as X402Route[]).map(x402Path)).toEqual(routes);
  });
});

describe('/api/v1/x402/lp-range without a real market', () => {
  it('refuses with 422 (not charged) and says why', async () => {
    fx.usdc = 4_000;
    const res = await GET(new NextRequest('https://afterbook.app/api/v1/x402/lp-range?symbol=NVDAc', { headers: { 'x-forwarded-for': '198.18.2.1' } }));
    fx.usdc = 500_000;
    expect(res.status).toBe(422);
    expect((await res.json()).noPriceReason).toMatch(/^No real market yet: NVDAc/);
  });
});
