// The second source for the real stock's price (2026-12-29): Chainlink checks Yahoo while the US market is open and is the
// reference at night. It must never change the exact gap, which the history, alerts, plan and basket weights read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TapeResult, TapeRow } from '../lib/market/tape';

const fx = vi.hoisted(() => ({ calls: [] as unknown[][], answer: (_: { functionName: string; address: string; args?: readonly string[] }): unknown => null, fail: false, hang: false, yahoo: { price: 100, time: 0 } }));
vi.mock('../lib/market/quote', async (real) => ({
  ...(await real<object>()),
  getClient: () => ({
    multicall: async ({ contracts }: { contracts: { functionName: string; address: string; args?: readonly string[] }[] }) => {
      fx.calls.push(contracts);
      if (fx.fail) throw new Error('node down');
      if (fx.hang) return new Promise(() => {});
      return contracts.map((c) => {
        const result = fx.answer(c);
        return result == null ? { status: 'failure', error: new Error('reverted') } : { status: 'success', result };
      });
    },
  }),
  // $100 a share at one share a token.
  readPoolState: async () => ({ sqrtPriceX96: BigInt(Math.round(Math.sqrt(100 / 100) * 2 ** 96)), tick: 0, liquidity: BigInt(1), multiplier: BigInt(1e18), multiplierRead: true, usdcReserveRaw: BigInt(500_000e6), stockReserveRaw: BigInt(5000e8), feePpm: 500 }),
}));
vi.mock('../lib/stocks/corporateActions', () => ({ checkMultiplierChange: async () => null }));
vi.mock('../lib/market/depthSamples', async (real) => ({ ...(await real<object>()), getRecentDepthSamples: async () => [] }));
vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ chart: { result: [{ meta: { regularMarketPrice: fx.yahoo.price, regularMarketTime: fx.yahoo.time } }] } }) }));

const { CHAINLINK_FEEDS, feedPrice, readFeedPrices } = await import('../lib/market/chainlink');
const { nightReference, realPriceFields, shownRow, stockMoved } = await import('../lib/market/realPrice');
const { isNightSession } = await import('../lib/market/marketClock');
const { getStock } = await import('../lib/stocks/tokens');
const { priceCheck } = await import('../lib/swap/simpleTrade');
const { toPublicTape } = await import('../lib/market/publicTape');
const { todayReference, shownReference } = await import('../lib/market/todaySnapshot');
const { heroGapBp, heroReferenceLabel, stockShareText } = await import('../lib/share/shareText');

const E18 = BigInt(1e18);
const at = (iso: string) => new Date(iso);
const OPEN = at('2026-12-29T15:30:00Z'); // Tuesday 10:30 in New York
const NIGHT = at('2026-12-30T03:00:00Z'); // Tuesday 22:00
const CLOSE_MS = Date.parse('2026-12-29T21:00:00Z');
const SATURDAY = at('2026-12-26T17:00:00Z');
const feed = (usd: number, asOfMs: number) => ({ usd, asOfMs });

/** Every feed answers `usd` a share, `sec` ago 0, one share a token, not paused. */
const answers = (usd: number, updated: number, over: { paused?: boolean; multiplier?: bigint } = {}) => (c: { functionName: string }) =>
  c.functionName === 'getOracleParams' ? [over.multiplier ?? E18, over.paused ?? false] : [BigInt(1), BigInt(Math.round(usd * 1e8)), BigInt(0), BigInt(updated), BigInt(1)];

beforeEach(() => {
  Object.assign(fx, { calls: [], fail: false, hang: false, answer: () => null });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reading the feeds', () => {
  it('SNDKc: the token’s price is 8 shares, so it is divided by the multiplier', () => {
    // Read on Base on 2026-12-29: $698.24 a token, multiplier 8.
    expect(feedPrice(BigInt(69_824_000_000), BigInt(1_798_537_380), BigInt(8) * E18, false)).toEqual({ usd: 87.28, asOfMs: 1_798_537_380_000 });
  });
  it('is nothing when paused, zero, negative or without a multiplier', () => {
    expect(feedPrice(BigInt(1e10), BigInt(1), E18, true)).toBeNull();
    expect(feedPrice(BigInt(0), BigInt(1), E18, false)).toBeNull();
    expect(feedPrice(BigInt(-5), BigInt(1), E18, false)).toBeNull();
    expect(feedPrice(BigInt(1e10), BigInt(1), BigInt(0), false)).toBeNull();
  });
  it('reads them all in one multicall, each with its own token’s multiplier and pause', async () => {
    fx.answer = answers(100, 1000);
    const prices = await readFeedPrices();
    expect(fx.calls).toHaveLength(1);
    expect(fx.calls[0]).toHaveLength(2 * Object.keys(CHAINLINK_FEEDS).length);
    expect(prices.size).toBe(Object.keys(CHAINLINK_FEEDS).length);
    expect(fx.calls[0][1]).toMatchObject({ functionName: 'getOracleParams', args: [getStock(Object.keys(CHAINLINK_FEEDS)[0])!.tokenAddress] });
  });
  it('every feed is for a stock we track, and no two share an address', () => {
    for (const s of Object.keys(CHAINLINK_FEEDS)) expect(getStock(s)?.symbol).toBe(s);
    expect(new Set(Object.values(CHAINLINK_FEEDS)).size).toBe(Object.keys(CHAINLINK_FEEDS).length);
  });
  it('leaves out one that can’t be read, or whose pause can’t be read, and keeps the rest', async () => {
    const ok = answers(100, 1000);
    fx.answer = (c) => (c.address === CHAINLINK_FEEDS.NVDAc || c.args?.[0] === getStock('TSLAc')!.tokenAddress ? null : ok(c));
    const prices = await readFeedPrices();
    expect(prices.has('NVDAc')).toBe(false);
    expect(prices.has('TSLAc')).toBe(false);
    expect(prices.size).toBe(Object.keys(CHAINLINK_FEEDS).length - 2);
  });
  it('is empty, not an error, when the node fails or hangs', async () => {
    fx.fail = true;
    expect((await readFeedPrices()).size).toBe(0);
    fx.fail = false;
    fx.hang = true;
    expect((await readFeedPrices()).size).toBe(0);
  }, 6000);
});

describe('the night session', () => {
  it.each([
    ['Sunday 20:00', '2026-12-28T01:00:00Z', true],
    ['Sunday 19:59', '2026-12-28T00:59:00Z', false],
    ['Tuesday 22:00', '2026-12-30T03:00:00Z', true],
    ['Wednesday 03:59', '2026-12-30T08:59:00Z', true],
    ['Wednesday 04:00', '2026-12-30T09:00:00Z', false],
    ['Friday 21:00', '2026-12-19T02:00:00Z', false],
    ['Saturday noon', '2026-12-26T17:00:00Z', false],
    ['Christmas Eve 21:00 (shut the next day)', '2026-12-25T02:00:00Z', false],
    ['Thanksgiving 21:00 (open the next day)', '2026-11-27T02:00:00Z', true],
  ])('%s', (_, iso, night) => expect(isNightSession(at(iso))).toBe(night));
});

describe('the two sources together', () => {
  const y = { usd: 100, asOfMs: CLOSE_MS };
  it('agree within 1%, differ past it, only while the market is open', () => {
    expect(realPriceFields(feed(100.9, 1), y, 'open', OPEN).sourcesDiffer).toBe(false);
    expect(realPriceFields(feed(101.1, 1), y, 'open', OPEN).sourcesDiffer).toBe(true);
    expect(realPriceFields(feed(98.9, 1), y, 'open', OPEN).sourcesDiffer).toBe(true);
    expect(realPriceFields(feed(98.9, 1), y, 'pre-market', OPEN).sourcesDiffer).toBe(false);
  });
  it('without a feed, or without Yahoo, nothing changes', () => {
    expect(realPriceFields(null, y, 'open', OPEN)).toEqual({ chainlink: null, sourcesDiffer: false, overnight: null });
    expect(realPriceFields(feed(90, 1), { usd: null, asOfMs: null }, 'open', OPEN)).toMatchObject({ sourcesDiffer: false, overnight: null });
  });
  it('at night uses a newer feed, and not one older than Yahoo’s price', () => {
    expect(realPriceFields(feed(97, CLOSE_MS + 1), y, 'closed-overnight', NIGHT).overnight).toEqual(feed(97, CLOSE_MS + 1));
    expect(realPriceFields(feed(97, CLOSE_MS), y, 'closed-overnight', NIGHT).overnight).toBeNull();
  });
  it('not on a weekend, and never a price a split away', () => {
    expect(realPriceFields(feed(97, Date.parse('2026-12-26T00:30:00Z')), { usd: 100, asOfMs: 1 }, 'closed-weekend', SATURDAY).overnight).toBeNull();
    for (const usd of [800, 12]) expect(realPriceFields(feed(usd, CLOSE_MS + 1), y, 'closed-overnight', NIGHT).overnight).toBeNull();
  });
});

const row = (p: Partial<TapeRow> = {}) =>
  ({ symbol: 'NVDAc', cashTicker: 'NVDA', name: 'NVIDIA Corporation', cashLastUsd: 100, cashAsOfMs: CLOSE_MS, cashPriceType: 'regular', cashStale: false, closeUsd: 100, closeAsOfMs: CLOSE_MS, onchainMidUsd: 97.1, basisBp: -290, depthUsd: 2_000_000, usdcDepthUsd: 1_000_000, stockDepthUsd: 1_000_000, multiplier: 1, chainlink: feed(97, CLOSE_MS + 60_000), sourcesDiffer: false, overnight: null, ...p }) as TapeRow;
const night = row({ overnight: feed(97, CLOSE_MS + 60_000) });

describe('what people see', () => {
  it('no "Fair price" when the sources differ', () => {
    const r = row({ cashLastUsd: 97.2, sourcesDiffer: true });
    expect(priceCheck(r, 'open')).toBeNull();
    expect(priceCheck({ ...r, sourcesDiffer: false }, 'open')).toMatchObject({ verdict: 'fair' });
  });
  it('at night: against Chainlink, "about", never "fair"', () => {
    expect(priceCheck(night, 'closed-overnight')).toMatchObject({ verdict: 'about', kind: 'overnight', refUsd: 97, cents: 10 });
    expect(priceCheck({ ...night, onchainMidUsd: 99 }, 'closed-overnight')).toMatchObject({ verdict: 'more', kind: 'overnight' });
  });
  it('a weekend or a feed that isn’t newer keeps the close', () => {
    expect(priceCheck(row(), 'closed-weekend')).toMatchObject({ verdict: 'less', kind: 'close', refUsd: 100 });
  });
  it('a night price left on a carried-over tape, or in an open market, is not used', () => {
    expect(nightReference({ ...night, cashStale: true }, 'closed-overnight')).toBeNull();
    expect(nightReference(night, 'open')).toBeNull();
    expect(shownRow(night, 'after-hours')).toBe(night);
  });
  it('4 am: the night price stays until Yahoo has a pre-market trade, so nothing turns "fair" by itself', () => {
    const early = new Date('2026-12-30T09:01:00Z');
    const at = (type: 'regular' | 'pre-market') => realPriceFields(feed(96, CLOSE_MS + 60_000), { usd: 100, asOfMs: CLOSE_MS, type }, 'pre-market', early);
    expect(priceCheck(row({ ...at('regular'), onchainMidUsd: 100.1 }), 'pre-market')).toMatchObject({ verdict: 'more', kind: 'overnight', refUsd: 96 });
    expect(at('pre-market').overnight).toBeNull();
  });
  it('never "fair" against an old close while the plan would wait: on a weekend too', () => {
    const r = row({ chainlink: feed(96, CLOSE_MS + 60_000), onchainMidUsd: 100.1 });
    expect(priceCheck(r, 'closed-weekend')).toBeNull();
    expect(stockMoved(r, 'closed-weekend')).toBe(true);
    // Cheaper than the close, but the real stock fell further: not "Costs less here" either.
    expect(priceCheck({ ...r, onchainMidUsd: 98, chainlink: feed(92, CLOSE_MS + 60_000) }, 'closed-weekend')).toBeNull();
    expect(priceCheck({ ...r, chainlink: feed(99, CLOSE_MS + 60_000) }, 'closed-weekend')).toMatchObject({ verdict: 'fair' });
    expect(stockMoved({ ...r, chainlink: null }, 'closed-weekend')).toBe(false);
  });
  it('the headline, its words and the shared sentence agree', () => {
    const tape = { rows: [night], session: { state: 'closed-overnight' } } as unknown as TapeResult;
    expect(heroGapBp(night, tape.session)).toBeCloseTo(10.3, 1);
    expect(shownReference(night, tape.session)).toMatchObject({ about: true, cashUsd: 97 });
    expect(heroReferenceLabel(night, tape)).toBe('the overnight price');
    expect(stockShareText(night, tape)).toBe('On Base, NVIDIA (NVDA) is trading about 0.10% above the overnight price.');
  });
});

describe('the exact gap never holds a night price', () => {
  it('the row the history, alerts, plan and weights read is unchanged', () => {
    expect(night).toMatchObject({ cashLastUsd: 100, cashPriceType: 'regular', basisBp: -290 });
    expect(todayReference(night, { state: 'closed-overnight' })).toMatchObject({ cashUsd: 100, word: 'close' });
  });
  it('agents get it apart from basisBp, with its type and source', () => {
    const [r] = toPublicTape({ rows: [night], fetchedAt: 1, session: { state: 'closed-overnight', label: '', nyTime: '' } } as unknown as TapeResult).rows;
    expect(r).toMatchObject({ cashUsd: 100, basisBp: -290, cashSource: 'yahoo', cashPriceType: 'regular', cashAsOf: CLOSE_MS });
    expect(r.overnight).toEqual({ source: 'chainlink', type: 'overnight', approximate: true, usd: 97, asOf: CLOSE_MS + 60_000, basisBp: 10 });
    expect(r.cashCheck).toMatchObject({ source: 'chainlink', differs: null });
  });
});

describe('the tape', () => {
  const build = async (now: Date) => {
    vi.setSystemTime(now);
    vi.resetModules();
    const { getTape } = await import('../lib/market/tape');
    return (await getTape()).rows;
  };
  const find = (rows: TapeRow[], s: string) => rows.find((r) => r.symbol === s)!;

  it('open and 2% apart: marked and logged once, the gap still Yahoo’s', async () => {
    fx.yahoo = { price: 100, time: OPEN.getTime() / 1000 };
    fx.answer = answers(102, OPEN.getTime() / 1000 - 60);
    const rows = await build(OPEN);
    expect(find(rows, 'NVDAc')).toMatchObject({ sourcesDiffer: true, cashLastUsd: 100 });
    expect(find(rows, 'NVDAc').basisBp).toBeCloseTo((find(rows, 'NVDAc').onchainMidUsd! / 100 - 1) * 10_000, 6);
    expect(find(rows, 'PLTRc')).toMatchObject({ chainlink: null, sourcesDiffer: false, overnight: null });
    const logs = vi.mocked(console.warn).mock.calls.filter(([m]) => String(m).includes('NVDAc'));
    expect(logs).toHaveLength(1);
    expect(logs[0][0]).toContain('Yahoo $100.00');
  });
  it('at night: the night price sits beside an unchanged close and gap', async () => {
    fx.yahoo = { price: 100, time: CLOSE_MS / 1000 };
    fx.answer = answers(97, CLOSE_MS / 1000 + 3600);
    const r = find(await build(NIGHT), 'NVDAc');
    expect(r).toMatchObject({ cashLastUsd: 100, cashPriceType: 'regular', overnight: { usd: 97 } });
    expect(r.basisBp).toBeCloseTo((r.onchainMidUsd! / 100 - 1) * 10_000, 6);
  });
  it('paused or unreadable feeds leave the tape as it was', async () => {
    fx.yahoo = { price: 100, time: OPEN.getTime() / 1000 };
    fx.answer = answers(150, 1, { paused: true });
    expect(find(await build(OPEN), 'NVDAc')).toMatchObject({ chainlink: null, sourcesDiffer: false, cashLastUsd: 100 });
    fx.fail = true;
    expect(find(await build(OPEN), 'NVDAc')).toMatchObject({ chainlink: null, sourcesDiffer: false, cashLastUsd: 100 });
  });
});
