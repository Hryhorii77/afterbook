import { describe, expect, it } from 'vitest';
import { STOCKS, getStock } from '../lib/stocks/tokens';
import type { TapeRow } from '../lib/market/tape';
import { simpleName, simpleStocks, SIMPLE_STOCKS } from '../lib/stocks/simpleStocks';
import { centsText, BASE_ACCOUNT_FEE_USD, buyChoices, centsOf, dollarsOf, highCostShare, offTyped, priceCheck, rawForUsd, sellForUsd, sellPart, sharePrice, sharesFigure, sharesOf, SIMPLE_MIN_BUY_USD, tradeCents, tradeCostUsd, tradeFeeUsd, usdcFigure } from '../lib/swap/simpleTrade';
import { afterFeeReserve } from '../lib/wallet/feeReserve';
import { MAX_SWAP_USD } from '../lib/swap/swapConstants';
import { acrossSplits, bucket, changeSince, chartLines } from '../lib/market/priceChart';
import { sessionClose } from '../lib/market/marketClock';
import { en } from '../lib/i18n/en';
import { uk } from '../lib/i18n/uk';

// Plan task 8 (2026-12-27): what Simple's Stock and Buy screens list, offer and say.
const row = (p: Partial<TapeRow> = {}) =>
  ({ symbol: 'NVDAc', cashTicker: 'NVDA', name: 'NVIDIA Corporation', onchainMidUsd: 100, cashLastUsd: 100, closeUsd: 99, cashPriceType: 'regular', cashStale: false, multiplier: 1, multiplierRead: true, depthUsd: 900_000, usdcDepthUsd: 400_000, stockDepthUsd: 500_000, ...p }) as TapeRow;
const usdc = (n: number) => BigInt(Math.round(n * 1e6));
const nvda = getStock('NVDAc')!;
const tokens = (n: number) => String(BigInt(Math.round(n * 1e6)) * BigInt(10) ** BigInt(nvda.decimals - 6));

describe('which stocks', () => {
  it('the deepest first, at most 12, none held back, thin or without a price', () => {
    const many = STOCKS.map((s, i) => row({ symbol: s.symbol, depthUsd: 300_000 + i }));
    const got = simpleStocks(many);
    expect(got).toHaveLength(SIMPLE_STOCKS);
    expect(got[0].depthUsd).toBeGreaterThan(got[1].depthUsd!);
    expect(got.map((r) => r.symbol)).not.toContain('IVVc');
    expect(simpleStocks([row({ depthUsd: 200_000 }), row({ onchainMidUsd: null, noMarket: true }), row({ usdcDepthUsd: 5 })])).toEqual([]);
  });
  it('everyday names, no company endings', () => {
    const names = Object.fromEntries(STOCKS.map((s) => [s.symbol, simpleName(s)]));
    expect(names).toMatchObject({ NVDAc: 'NVIDIA', GOOGLc: 'Google', SPCXc: 'SpaceX', TSLAc: 'Tesla', AAPLc: 'Apple', ANTc: 'Anthropic', NFLXc: 'Netflix', INFYc: 'Infosys' });
    for (const n of Object.values(names)) expect(n).not.toMatch(/,|\b(Inc|Corp|Corporation|PLC|Limited)\b/i);
    expect(new Set(Object.values(names)).size).toBe(STOCKS.length);
  });
});

describe('amounts', () => {
  it('$0.50, $1, $5 and all there is to the cent, never more than the wallet has or the swap cap', () => {
    const cents = (raw: bigint) => centsOf(raw, 1, 6);
    expect(SIMPLE_MIN_BUY_USD).toBe(0.1);
    expect(buyChoices(undefined)).toEqual({ picks: [0.5, 1, 5], all: null });
    expect(buyChoices(cents(usdc(24.109999)))).toEqual({ picks: [0.5, 1, 5], all: 24.1 });
    expect(buyChoices(cents(usdc(3.64)))).toEqual({ picks: [0.5, 1], all: 3.64 });
    expect(buyChoices(cents(usdc(0.5)))).toEqual({ picks: [0.5], all: 0.5 });
    expect(buyChoices(cents(usdc(0.1)))).toEqual({ picks: [], all: 0.1 });
    for (const n of [0, 0.02, 0.09, 0.099999]) expect(buyChoices(cents(usdc(n)))).toEqual({ picks: [], all: null });
    // Base Account keeps 5 cents for its fee.
    expect(buyChoices(cents(afterFeeReserve(usdc(0.14))))).toEqual({ picks: [], all: null });
    expect(buyChoices(cents(afterFeeReserve(usdc(0.15))))).toEqual({ picks: [], all: 0.1 });
    expect(buyChoices(cents(usdc(90_000)))).toEqual({ picks: [0.5, 1, 5], all: MAX_SWAP_USD });
  });
  it('every cent amount survives the way to raw units and back, so "All" stays the amount shown', () => {
    for (let c = 10; c < 3_000; c++) {
      expect(centsOf(usdc(c / 100), 1, 6)).toBe(c);
      expect(centsOf(rawForUsd((c / 100).toFixed(2), 1_540.58069884, 18)!, 1_540.58069884, 18)).toBe(c);
    }
  });
  it('"All" sells exactly the balance, a part never more', () => {
    const held = BigInt('300000000000000001');
    expect(sellPart(held, 100)).toBe(held);
    expect(sellPart(held, 25) <= held / BigInt(4)).toBe(true);
    expect(sellPart(BigInt(1), 25)).toBe(BigInt(0));
  });
  it('typed dollars become tokens or ETH, never worth more than was typed', () => {
    expect(Number(rawForUsd('5', 200, 18)) / 1e18).toBeCloseTo(0.025, 12);
    expect(rawForUsd('5', 2_000, 18)).toBe(BigInt('2500000000000000'));
    for (const empty of ['', '0', '0.', '.']) expect(rawForUsd(empty, 200, 18)).toBeNull();
    expect(rawForUsd('5', 0, 18)).toBeNull();
    for (const [d, price] of [['5', 187.31], ['19.99', 3_141.59], ['0.01', 87.79]] as const) expect((Number(rawForUsd(d, price, 18)) / 1e18) * price).toBeLessThanOrEqual(Number(d) * (1 + 1e-12));
  });
  it('typed dollars are worked out again only once the price has really moved', () => {
    const wei = rawForUsd('100', 3_000, 18)!;
    expect([3_000, 3_014, 2_986].some((p) => offTyped(wei, '100', p, 18))).toBe(false);
    expect([3_016, 3_150, 2_850].every((p) => offTyped(wei, '100', p, 18))).toBe(true);
  });
  it('a sale for all the dollars shown sells all of it; more than that is more than the wallet has', () => {
    const held = BigInt('1579912345678901234');
    const shown = (centsOf(held, 187.31, 18) / 100).toFixed(2);
    expect(sellForUsd(shown, 187.31, held, 18)).toBe(held);
    expect(sellForUsd('5', 187.31, held, 18)! < held).toBe(true);
    expect(sellForUsd(String(Number(shown) + 1), 187.31, held, 18)! > held).toBe(true);
    expect(sellForUsd('', 187.31, held, 18)).toBeNull();
    expect(sellForUsd('0', 187.31, BigInt(1), 18)).toBeNull(); // dust worth no cent: an empty amount never means "all"
  });
});

describe('what it says about the price', () => {
  it('shares, not tokens, and nothing when the ratio was not read', () => {
    expect(sharesOf(tokens(0.5), nvda, row({ multiplier: 8 }))).toBeCloseTo(4);
    expect(sharesOf(tokens(0.5), nvda, row({ multiplierRead: false }))).toBeNull();
  });
  it('no price when the ratio was not read: a split stock would show several times its price', () => {
    expect(sharePrice(row())).toBe(100);
    for (const r of [row({ multiplierRead: false }), row({ multiplier: null }), row({ onchainMidUsd: null })]) expect(sharePrice(r)).toBeNull();
  });
  it('"At least" is never more than what the swap enforces', () => {
    for (const n of [0.00766, 0.0351499, 0.99999, 1.23456, 9.99999, 12.349, 21282.729, 0.29, 3]) {
      const said = Number(sharesFigure(n).replace(/,/g, ''));
      expect(said <= n * (1 + 1e-9) && said > n * 0.999, `${n} ${said}`).toBe(true);
    }
    expect([0, 0.29, 3, 1e-9].map(sharesFigure)).toEqual(['0', '0.29', '3', '<0.00000001']);
    expect(['4999999', '1150000', '24109999'].map(usdcFigure)).toEqual(['$4.99', '$1.15', '$24.10']);
    expect(['99877', '500000', '20000', '999999', '1000000', '99', '0'].map(usdcFigure)).toEqual(['$0.0998', '$0.50', '$0.02', '$0.9999', '$1.00', '$0.00', '$0.00']);
  });
  it('under $1 a holding shows a hundredth of a cent, and only all of it sells all of it', () => {
    const held = BigInt(71_453);
    expect(dollarsOf(held, 139.8, 8)).toBe('0.0998');
    expect(sellForUsd('0.0998', 139.8, held, 8)).toBe(held);
    expect(sellForUsd('0.09', 139.8, held, 8)! < held).toBe(true); // was all of it, a tenth more than typed
    expect(sellForUsd('0.11', 139.8, held, 8)! > held).toBe(true);
    // The price ticks between reading the balance and typing it: still all of it, never dust or "more than you have".
    for (const tick of [0.9998, 1.0002, 0.997, 1.003]) expect(sellForUsd('0.0998', 139.8 * tick, held, 8)).toBe(held);
    expect(sellForUsd('0.0998', 139.8 * 1.02, held, 8)! < held).toBe(true);
    expect([0.3, 12.5, 1, 0.99999].map((n) => dollarsOf(BigInt(Math.round(n * 1e8)), 1, 8))).toEqual(['0.30', '12.50', '1.00', '0.9999']);
  });
  it('the cost is what is lost against the price on screen, plus the network fee', () => {
    const buy = { side: 'buy' as const, amountIn: usdc(20).toString(), amountOut: tokens(0.1998), gasUsd: 0.01, amountInUsd: 20 };
    expect(tradeCostUsd(buy, nvda, row())).toBeCloseTo(0.03);
    expect(tradeCostUsd({ ...buy, amountOut: tokens(0.2001) }, nvda, row())).toBeCloseTo(0.01); // a better fill is never a negative cost
    expect(tradeCostUsd({ side: 'sell', amountIn: tokens(0.2), amountOut: usdc(19.9).toString(), gasUsd: 0.01, amountInUsd: 20 }, nvda, row())).toBeCloseTo(0.11);
    expect(tradeCostUsd(buy, nvda, row({ onchainMidUsd: null }))).toBeNull();
    // Paid with ETH: amountIn is wei, so its dollars are the checked ETH price's.
    expect(tradeCostUsd({ ...buy, amountIn: '10000000000000000', payWith: 'ETH' }, nvda, row())).toBeCloseTo(0.03);
  });
  it('says a buy costs over 3% in words, counting the fee Base Account really takes', () => {
    const buy = (usd: number, more = {}) => ({ side: 'buy' as const, amountIn: usdc(usd).toString(), amountOut: tokens(usd / 100), gasUsd: 0.0035, amountInUsd: usd, ...more });
    const share = (q: ReturnType<typeof buy>, fee = 0) => highCostShare(q, tradeCostUsd(q, nvda, row(), fee));
    expect(share(buy(0.1))).toBe('3.5%');
    expect([0.5, 1, 5].map((n) => share(buy(n)))).toEqual([null, null, null]);
    expect([0.1, 0.5].map((n) => share(buy(n), BASE_ACCOUNT_FEE_USD))).toEqual(['10%', null]);
    expect(share(buy(0.1, { payWith: 'ETH', amountIn: '65000000000000' }))).toBe('3.5%'); // of its dollars, not its wei
    expect(highCostShare(buy(0.1), null)).toBeNull();
    expect(highCostShare(buy(0.1), tradeFeeUsd(buy(0.1), BASE_ACCOUNT_FEE_USD))).toBe('10%'); // no price: the fee alone
    // The owner's sale of 2026-12-28: of the dollars it brings in, not of the tokens sold.
    const sale = { side: 'sell' as const, amountIn: '71453', amountOut: '99877', amountInUsd: 0.1 };
    expect([0.0051, 0.02, 0.002].map((c) => highCostShare(sale, c))).toEqual(['5.1%', '20%', null]);
  });
  it('fair within 0.5% either way; the difference is between the two prices shown', () => {
    expect(priceCheck(row({ onchainMidUsd: 100.04 }), 'open')).toEqual({ verdict: 'fair', refUsd: 100, kind: 'live', cents: 4 });
    expect(priceCheck(row({ onchainMidUsd: 100.6 }), 'open')?.verdict).toBe('more');
    expect(priceCheck(row({ onchainMidUsd: 99.4 }), 'open')).toMatchObject({ verdict: 'less', cents: -60 });
  });
  it('compares with the last close while the market is shut, and with nothing when there is nothing', () => {
    expect(priceCheck(row(), 'closed-weekend')).toMatchObject({ refUsd: 99, kind: 'close', verdict: 'more' });
    for (const r of [row({ cashStale: true }), row({ onchainMidUsd: null }), row({ multiplierRead: false }), row({ cashLastUsd: null, closeUsd: null })]) expect(priceCheck(r, 'open')).toBeNull();
  });
  it('counts cents and shares in both languages', () => {
    expect([1, 4].map(en.simple.check.cents)).toEqual(['1 cent', '4 cents']);
    expect([1, 4, 11].map(uk.simple.check.cents)).toEqual(['1 цент', '4 центи', '11 центів']);
    expect(['1', '0.3', '5', '1,000', '1,002', '1,000.5'].map(uk.simple.shares)).toEqual(['1 акція', '0.3 акції', '5 акцій', '1,000 акцій', '1,002 акції', '1,000.5 акції']);
  });
});

describe('the chart', () => {
  const HOUR = 3_600_000;
  const now = 1_800_000_000_000;
  const every = (hours: number) => Array.from({ length: hours + 1 }, (_, i) => ({ ts: now - (hours - i) * HOUR, priceUsd: 100 + i }));
  it('leaves out the time before the first price, and gives no change for it', () => {
    const two = chartLines(every(48), now);
    expect(two.day.points.every((p) => p != null)).toBe(true);
    expect(two.day.changePct).toBeCloseTo((148 / 124 - 1) * 100);
    expect(two.week.points[0]).toBeNull();
    expect(two.week.changePct).toBeNull();
    expect(chartLines([], now).day).toMatchObject({ changePct: null });
  });
  it('a stock split is not a crash, and a real fall still is', () => {
    // Every 5 minutes, up a little each time, as the real samples are.
    const steady = Array.from({ length: 600 }, (_, i) => ({ ts: now - (599 - i) * 300_000, priceUsd: 700 + i / 100 }));
    const after = (part: number) => steady.map((s, i) => (i < 400 ? s : { ...s, priceUsd: s.priceUsd * part }));
    const day = chartLines(after(1 / 8), now).day;
    expect(Math.abs(day.changePct!)).toBeLessThan(1);
    expect(day.points.every((p) => p != null && p > 85 && p < 90)).toBe(true);
    expect(Math.abs(changeSince(after(5), now, 24 * HOUR)!)).toBeLessThan(1); // a reverse split
    expect(changeSince(after(0.7), now, 24 * HOUR)).toBeLessThan(-25);
  });
  it('a bad sample (shares per token unread) does not rescale what came before it', () => {
    const steady = Array.from({ length: 600 }, (_, i) => ({ ts: now - (599 - i) * 300_000, priceUsd: 700 + i / 100 }));
    const bad = (from: number, to: number) => steady.map((s, i) => (i >= from && i < to ? { ...s, priceUsd: s.priceUsd * 8 } : s));
    // For 5 minutes, half an hour, an hour and a half, and just now.
    for (const [from, to] of [[450, 451], [450, 456], [450, 468], [597, 598]]) expect(Math.abs(changeSince(bad(from, to), now, 24 * HOUR)!), `${from}-${to}`).toBeLessThan(1);
    expect(acrossSplits(bad(599, 600)).slice(0, 599)).toEqual(steady.slice(0, 599));
    expect(acrossSplits(bad(450, 451)).filter((_, i) => i !== 450)).toEqual(steady.filter((_, i) => i !== 450));
    // A real split, then a bad sample.
    const both = steady.map((s, i) => (i < 400 || i === 500 ? s : { ...s, priceUsd: s.priceUsd / 8 }));
    expect(Math.abs(changeSince(both, now, 24 * HOUR)!)).toBeLessThan(1);
  });
  it('takes the last price before each slot ends', () => expect(bucket([{ ts: 1, priceUsd: 5 }, { ts: 6, priceUsd: 7 }], 0, 10, 5)).toEqual([5, 5, 7, 7, 7]));
  it('no change without a price near the start', () => expect(changeSince(every(20), now, 24 * HOUR)).toBeNull());
});

it('the US market closes at 4 pm in New York, 1 pm on an early-close day, winter and summer', () => {
  expect(sessionClose(new Date('2026-12-28T15:00:00Z')).toISOString()).toBe('2026-12-28T21:00:00.000Z');
  expect(sessionClose(new Date('2026-07-01T15:00:00Z')).toISOString()).toBe('2026-07-01T20:00:00.000Z');
  expect(sessionClose(new Date('2026-12-24T15:00:00Z')).toISOString()).toBe('2026-12-24T18:00:00.000Z');
});

describe('money on Home and the Done screen', () => {
  it('is whole cents, rounded down, and never $0.00 for something', () => {
    expect([223.019, 0.9013, 0.5596, 0.29, 1.1, 0].map((n) => centsText(n))).toEqual(['$223.01', '$0.90', '$0.55', '$0.29', '$1.10', '$0.00']);
  });
  it('under two cents keeps two digits that count, still rounded down', () => {
    expect([0.02, 0.0199, 0.0157, 0.01, 0.009999, 0.0043, 0.00029, 0.000021, 0.000001].map((n) => centsText(n))).toEqual(['$0.02', '$0.019', '$0.015', '$0.01', '$0.0099', '$0.0043', '$0.00029', '$0.000021', '$0.000001']);
    expect(centsText(1e-9)).toBe('<$0.000001');
    // A finished trade: the nearest cent, but never a tiny one made bigger.
    expect([0.3994, 2.119, 0.29, 1250.505, 0.02, 0.0149, 0.0051, 0.0043].map((n) => tradeCents(n))).toEqual(['$0.40', '$2.12', '$0.29', '$1,250.51', '$0.02', '$0.014', '$0.0051', '$0.0043']);
  });
});
