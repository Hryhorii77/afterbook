import { describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { precheck, withPrecheck } from '../lib/server/x402Precheck';
import { X402_DISCOVERY, exampleUrl, type X402Route } from '../lib/server/x402Routes';

vi.mock('server-only', () => ({}));

// Free 400s before the paywall (agents' feedback, 2026-12-02): a bad call used to get the 402 first.
const q = (s: string) => new URLSearchParams(s);
const routes = Object.keys(X402_DISCOVERY) as X402Route[];

describe('precheck', () => {
  for (const route of routes) {
    it(`${route}: its own example passes`, () => {
      expect(precheck(route, new URL(exampleUrl(route)).searchParams)).toBeNull();
    });
  }
  it('names what is wrong', () => {
    expect(precheck('basket', q('theme=AI&budgetUsd=200'))).toMatch(/^unknown theme: AI \(themes: Any, AI chips/);
    expect(precheck('quote', q('symbol=NVDAc&usdcIn=10&direction=sell'))).toMatch(/execute-link with direction=sell/);
    expect(precheck('quote', q('symbol=XYZ&usdcIn=10'))).toBe('unknown symbol');
    expect(precheck('quote', q('symbol=NVDAc'))).toBe('missing parameter: usdcIn');
    expect(precheck('quote', q('symbol=NVDAc&usdcIn=0'))).toMatch(/^usdcIn must be a number, more than 0/);
    expect(precheck('quote', q('symbol=NVDAc&usdcIn=abc'))).toMatch(/^usdcIn must be a number/);
    expect(precheck('execute-link', q('symbol=NVDAc&usdcIn=10&direction=short'))).toBe('direction must be one of: buy, sell');
    expect(precheck('lp-range', q('symbol=NVDAc&targetProbabilityPct=100'))).toMatch(/under 100/);
    expect(precheck('history', q('symbol=NVDAc&since=1.5'))).toMatch(/whole number/);
    expect(precheck('loan-health', q('wallet=0x123'))).toBe('wallet is not in the right form');
    expect(precheck('loan-health', q('wallet=0xa4d5947Eb727A052bae69C593FfC84247EC9864E&threshold=5'))).toMatch(/at most 3/);
    expect(precheck('liquidation-capacity', q('symbol=NVDAc&borrowUsd=10'))).toBe('pass both collateralShares and borrowUsd, or neither');
    expect(precheck('plan', q('budgetUsd=5'))).toMatch(/budget must be between/);
    expect(precheck('plan', q('symbols=NVDAc,MSFTc,AAPLc&budgetUsd=25'))).toMatch(/at least \$10 per stock: \$30 for 3 stocks/);
    expect(precheck('plan', q('symbols=NVDAc,XYZ&budgetUsd=100'))).toBe('unknown symbol: XYZ');
    expect(precheck('tape', q('t=1'))).toBe('unknown parameter: t (allowed: none)');
  });
  it('an empty optional value counts as left out; an empty required one does not', () => {
    expect(precheck('lp-range', q('symbol=NVDAc&holdingDays=&targetProbabilityPct='))).toBeNull();
    expect(precheck('history', q('symbol=NVDAc&since='))).toBeNull();
    expect(precheck('quote', q('symbol=NVDAc&usdcIn='))).toMatch(/^usdcIn must be a number/);
  });
  it('trade: the declaration, and the amount that goes with the side, before any payment (2026-12-03)', () => {
    expect(precheck('trade', q('symbol=NVDAc&side=buy&usdcIn=100'))).toBe('missing parameter: notUsPerson');
    expect(precheck('trade', q('symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=yes'))).toBe('notUsPerson must be one of: true');
    expect(precheck('trade', q('symbol=NVDAc&side=buy&notUsPerson=true'))).toMatch(/a buy takes usdcIn/);
    expect(precheck('trade', q('symbol=NVDAc&side=buy&usdcIn=100&tokensIn=1&notUsPerson=true'))).toMatch(/a buy takes usdcIn/);
    expect(precheck('trade', q('symbol=NVDAc&side=sell&usdcIn=100&notUsPerson=true'))).toMatch(/a sell takes tokensIn/);
    expect(precheck('trade', q('symbol=NVDAc&side=sell&tokensIn=0.5&earningsDays=2&notUsPerson=true'))).toMatch(/a sell takes only maxCostBp/);
    expect(precheck('trade', q('symbol=NVDAc&side=sell&tokensIn=0.5&maxCostBp=20&notUsPerson=true'))).toBeNull(); // a sell's cost limit
    expect(precheck('trade', q('symbol=NVDAc&side=sell&tokensIn=0.123456789&notUsPerson=true'))).toBe('tokensIn is not in the right form');
    expect(precheck('trade', q('symbol=NVDAc&side=buy&usdcIn=30000&notUsPerson=true'))).toMatch(/usdcIn must be a number, at least 1 and at most 25000/);
    expect(precheck('trade', q('symbol=NVDAc&side=sell&tokensIn=0.5&notUsPerson=true'))).toBeNull();
    expect(precheck('trade', q('symbol=NVDAc&side=buy&usdcIn=100&slippageBps=30&notUsPerson=true'))).toBeNull();
  });

  it('lets a good call through', () => {
    expect(precheck('execute-link', q('symbol=NVDAc&usdcIn=50&direction=sell'))).toBeNull();
    expect(precheck('liquidation-capacity', q('symbol=NVDAc&collateralShares=2&borrowUsd=100&marketId=aave:3'))).toBeNull();
    expect(precheck('basket', q('theme=Memory+%26+storage&exclude=Energy&budgetUsd=900&minStocks=2'))).toBeNull();
  });
});

describe('withPrecheck', () => {
  it('a bad call gets a free 400 and never reaches the paywall; a good one does', async () => {
    const paid = vi.fn(async () => NextResponse.json({ error: 'Payment required' }, { status: 402 }));
    const GET = withPrecheck('basket', paid);
    const bad = await GET(new NextRequest('https://afterbook.app/api/v1/x402/basket?theme=AI&budgetUsd=200'));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ charged: false, error: expect.stringMatching(/^unknown theme/) });
    expect(paid).not.toHaveBeenCalled();
    // A bare GET (no query) still gets the 402: it is how the price and payTo are read.
    expect((await GET(new NextRequest('https://afterbook.app/api/v1/x402/basket'))).status).toBe(402);
    expect(paid).toHaveBeenCalledTimes(1);
    const good = await GET(new NextRequest(exampleUrl('basket')));
    expect(good.status).toBe(402);
    expect(paid).toHaveBeenCalledTimes(2);
  });
});
