// Borrowing while the US market is shut (lib/lending/shutMarket.ts) and the hours of the feeds behind Aave's prices.
import { describe, expect, it } from 'vitest';
import { maxBorrowRaw, SAFE_HEALTH, type AavePosition, type AaveReserve } from '../lib/lending/aaveBorrow';
import { addable, addRefused, baseConfirm, basePricesOf, feedStatuses, feedStop, feedStopText, healthAtBase, healthDown, signRefusal, type BasePrices, type FeedStatus } from '../lib/lending/shutMarket';
import { planRescue } from '../lib/lending/rescue';
import { longBreakText } from '../lib/lending/loanHealth';
import { feedHoursText, feedsResumeAt, feedsRunning, feedStuck, LAST_LISTED_YEAR } from '../lib/market/marketClock';

const NVDA: AaveReserve = { reserveId: 5, symbol: 'NVDAc', token: '0xb20000000000000000000078ee7ce2fe4908108c', decimals: 8, collateralFactor: 0.7 };
const AAPL: AaveReserve = { reserveId: 0, symbol: 'AAPLc', token: '0xb200000000000000000000c2e324d24d7eecd1fb', decimals: 8, collateralFactor: 0.78 };
const tokens = (n: number) => BigInt(Math.round(n * 1e8));
const usdc = (n: number) => BigInt(Math.round(n * 1e6));
const SATURDAY = Date.parse('2027-01-09T15:00:00Z');
const FRIDAY_LAST = Date.parse('2027-01-08T20:30:00Z'); // Friday 15:30 in New York

/** NVDAc posted (at $200, counts 70%) and USDC owed. */
const loan = (posted: number, debt: number, aapl = 0): AavePosition => ({
  collateral: [
    { reserve: NVDA, suppliedRaw: tokens(posted), enabled: posted > 0, priceUsd: 200 },
    { reserve: AAPL, suppliedRaw: tokens(aapl), enabled: aapl > 0, priceUsd: 300 },
  ],
  debtRaw: usdc(debt),
});
const baseAt = (share: number, fetchedAt = SATURDAY): BasePrices => ({ prices: new Map([['NVDAc', 200 * share], ['AAPLc', 300 * share]]), fetchedAt });
const borrow = (usd: number, add = 0) => ({ reserveId: NVDA.reserveId, addRaw: tokens(add), borrowRaw: usdc(usd) });

describe('health at Base’s price', () => {
  it('a weekend with Base 10% lower: the loan now, and what is being typed', () => {
    expect(healthAtBase(loan(10, 700), baseAt(0.9), SATURDAY)).toEqual({ kind: 'known', health: expect.closeTo(1.8) });
    // 1,400 / 1,050 = 1.33 at Aave's price, 1.2 at Base's.
    expect(baseConfirm(loan(10, 700), borrow(350), baseAt(0.9), SATURDAY)).toEqual({ level: 'low', health: expect.closeTo(1.2) });
    // At the 1.5 limit, 10% lower is still 1.35: nothing to confirm.
    expect(baseConfirm(loan(10, 700), borrow(233), baseAt(0.9), SATURDAY)).toBeNull();
  });
  it('a first loan: nothing owed yet, so only the typed amount has a health', () => {
    const none = loan(0, 0);
    expect(healthAtBase(none, baseAt(0.9), SATURDAY)).toEqual({ kind: 'hidden' });
    expect(baseConfirm(none, borrow(1000, 10), baseAt(0.8), SATURDAY)).toEqual({ level: 'low', health: expect.closeTo(1.12) });
    expect(baseConfirm(none, borrow(1000, 10), baseAt(0.7), SATURDAY)).toEqual({ level: 'sold', health: expect.closeTo(0.98) });
  });
  it('an old, missing or partial tape says so instead of hiding the line', () => {
    const at = (b: BasePrices | null) => healthAtBase(loan(10, 700), b, SATURDAY).kind;
    expect(at(baseAt(0.9, SATURDAY - 90_000))).toBe('known');
    expect(at(baseAt(0.9, SATURDAY - 90_001))).toBe('unknown');
    expect(at(null)).toBe('unknown');
    expect(at({ prices: new Map([['AAPLc', 300]]), fetchedAt: SATURDAY })).toBe('unknown');
    // It can't be known to be safe either, so it is asked about; repaying never is.
    expect(baseConfirm(loan(10, 700), borrow(350), null, SATURDAY)).toEqual({ level: 'unknown' });
    expect(baseConfirm(loan(10, 700), { reserveId: NVDA.reserveId, repayRaw: usdc(10) }, null, SATURDAY)).toBeNull();
  });
  it('is hidden while the real stocks trade', () => {
    const monday = Date.parse('2027-01-11T16:00:00Z');
    expect(healthAtBase(loan(10, 700), baseAt(0.9, monday), monday).kind).toBe('hidden');
  });
  it('asks before a withdrawal, never before repaying, adding, or taking out what backs no loan', () => {
    const at = (pos: AavePosition, change: object) => baseConfirm(pos, { reserveId: NVDA.reserveId, ...change }, baseAt(0.9), SATURDAY);
    expect(at(loan(10, 700), { withdrawRaw: tokens(3.5) })).toEqual({ level: 'low', health: expect.closeTo(1.17) }); // 910 x 0.9 / 700
    expect(at(loan(10, 1390), { repayRaw: usdc(10) })).toBeNull();
    expect(at(loan(10, 1390), { addRaw: tokens(0.1) })).toBeNull();
    expect(at(loan(10, 0), { withdrawRaw: tokens(10) })).toBeNull();
  });
  it('never moves the limit, which stays on Aave’s price', () => {
    expect(Number(maxBorrowRaw(loan(10, 0), 1e6, SAFE_HEALTH)) / 1e6).toBeCloseTo(1400 / 1.5, 3);
  });
});

describe('a paused, stuck or unread feed', () => {
  const ok: FeedStatus = { pausedBy: null, updatedAtMs: FRIDAY_LAST };
  const feeds = (nvda: FeedStatus | null, aapl: FeedStatus | null = ok) => new Map([[NVDA.reserveId, nvda], [AAPL.reserveId, aapl]].filter((x): x is [number, FeedStatus] => x[1] != null));
  const paused = feeds({ pausedBy: 'Chainlink', updatedAtMs: FRIDAY_LAST });
  const stop = (pos: AavePosition, change: object, f: Map<number, FeedStatus>, now = SATURDAY) => feedStop(pos, { reserveId: NVDA.reserveId, ...change }, f, now);

  it('paused: no borrow or withdrawal, including against another stock in the same loan', () => {
    expect(stop(loan(10, 0), { borrowRaw: usdc(10) }, paused)).toMatchObject({ why: 'paused', symbol: 'NVDAc', by: 'Chainlink' });
    expect(stop(loan(0, 0), { addRaw: tokens(1), borrowRaw: usdc(10) }, paused)?.why).toBe('paused');
    expect(stop(loan(10, 100), { withdrawRaw: tokens(1) }, paused)?.why).toBe('paused');
    expect(stop(loan(10, 100, 5), { reserveId: AAPL.reserveId, withdrawRaw: tokens(1) }, paused)?.symbol).toBe('NVDAc');
    expect(stop(loan(10, 0), { borrowRaw: usdc(10) }, feeds({ pausedBy: 'Aave', updatedAtMs: 0 }))?.by).toBe('Aave');
  });
  it('paused: repaying and adding collateral always go ahead, unread feeds too', () => {
    for (const f of [paused, new Map<number, FeedStatus>()]) {
      expect(stop(loan(10, 700), { repayRaw: usdc(700) }, f)).toBeNull();
      expect(stop(loan(10, 700), { addRaw: tokens(1) }, f)).toBeNull();
    }
    expect(feedStopText(stop(loan(10, 700), { borrowRaw: usdc(1) }, paused)!)).toContain('you can still repay and add collateral');
    // With one stock paused by each, Aave's is told: it changes what can still be added.
    expect(stop(loan(10, 100, 5), { borrowRaw: usdc(10) }, feeds({ pausedBy: 'Chainlink', updatedAtMs: 0 }, { pausedBy: 'Aave', updatedAtMs: 0 }))).toMatchObject({ symbol: 'AAPLc', by: 'Aave' });
    // Aave's own pause refuses more of that stock too.
    expect(feedStopText({ why: 'paused', symbol: 'NVDAc', by: 'Aave' })).toContain('add another stock as collateral');
  });
  it('only Aave’s own pause refuses more of a stock, and the rescue planner leaves that stock out', () => {
    const aave = feeds({ pausedBy: 'Aave', updatedAtMs: 0 });
    expect([addRefused(NVDA.reserveId, aave), addRefused(AAPL.reserveId, aave), addRefused(NVDA.reserveId, paused), addRefused(NVDA.reserveId, new Map())]).toEqual([true, false, false, false]);
    const held = new Map([[NVDA.reserveId, tokens(50)], [AAPL.reserveId, tokens(50)]]);
    const adds = (f: Map<number, FeedStatus>) => {
      const plan = planRescue(loan(10, 1000), { fall: 0.2, target: 1.5, chainHealth: 1.4, balances: addable(held, f), usdcBalance: BigInt(0) });
      return plan.kind === 'plan' ? plan.adds.map((a) => a.reserve.symbol) : plan.kind;
    };
    expect(adds(paused)).toEqual(['NVDAc', 'AAPLc']);
    expect(adds(aave)).toEqual(['AAPLc']);
  });
  it('a pause of a stock that isn’t behind the loan doesn’t stop it', () => {
    expect(stop(loan(0, 0, 5), { reserveId: AAPL.reserveId, borrowRaw: usdc(10) }, paused)).toBeNull();
  });
  it('an old update over a weekend is normal; a day of running time without one is not', () => {
    expect(stop(loan(10, 0), { borrowRaw: usdc(10) }, feeds(ok))).toBeNull();
    expect(stop(loan(10, 0), { borrowRaw: usdc(10) }, feeds(ok), Date.parse('2027-01-12T20:00:00Z'))?.why).toBe('stuck');
  });
  it('unread stops what relies on it, and never the way out with no loan', () => {
    expect(stop(loan(10, 0), { borrowRaw: usdc(10) }, feeds(null))?.why).toBe('unread');
    expect(stop(loan(10, 700), { withdrawRaw: tokens(1) }, feeds(null))?.why).toBe('unread');
    expect(stop(loan(10, 0), { withdrawRaw: tokens(1) }, feeds(null))).toBeNull();
  });
  it('with no loan a paused feed doesn’t hold anyone’s stock; Aave’s own pause does, as Aave won’t pay it out', () => {
    expect(stop(loan(10, 0), { withdrawRaw: tokens(1) }, paused)).toBeNull();
    expect(stop(loan(10, 0), { withdrawRaw: tokens(1) }, feeds({ pausedBy: 'Aave', updatedAtMs: 0 }))?.by).toBe('Aave');
  });
});

describe('just before signing', () => {
  const good = new Map<number, FeedStatus>([[NVDA.reserveId, { pausedBy: null, updatedAtMs: FRIDAY_LAST }]]);
  const sign = (change: object, base: BasePrices | null, ticked: Parameters<typeof signRefusal>[3] = null, feeds = good, pos = loan(10, 700)) =>
    signRefusal(pos, { reserveId: NVDA.reserveId, ...change }, { feeds, base }, ticked, SATURDAY);
  const risky = { borrowRaw: usdc(350) };

  it('a price that fell since the page showed it asks for the tick it needs', () => {
    expect(sign(risky, baseAt(1))).toBeNull();
    expect(sign(risky, baseAt(0.9))).toContain('would now be 1.2');
    expect(healthDown(0.996)).toBe('0.99'); // never rounded up to the line it is under
    expect(sign(risky, baseAt(0.9), 'low')).toBeNull();
    expect(sign(risky, baseAt(0.7), 'low')).toContain('would now be 0.93');
    expect(sign(risky, baseAt(0.9), 'sold')).toBeNull();
  });
  it('a failed price read is asked about, and no other tick covers it', () => {
    expect(sign(risky, null)).toContain("can't be checked");
    expect(sign(risky, null, 'low')).toContain("can't be checked");
    expect(sign(risky, null, 'unknown')).toBeNull();
    expect(sign(risky, baseAt(0.9), 'unknown')).toContain('would now be');
  });
  it('without Base’s own time a borrow or withdrawal waits; repaying and adding don’t', () => {
    const at = (change: object) => signRefusal(loan(10, 700), { reserveId: NVDA.reserveId, ...change }, { feeds: good, base: baseAt(1) }, 'sold', null);
    expect([at(risky), at({ withdrawRaw: tokens(1) })]).toEqual([expect.stringContaining("couldn't be read"), expect.stringContaining("couldn't be read")]);
    expect([at({ repayRaw: usdc(1) }), at({ addRaw: tokens(1) })]).toEqual([null, null]);
  });
  it('failed feed reads stop a borrow whatever is ticked, and never a repay or more collateral', () => {
    expect(sign(risky, baseAt(1), 'sold', new Map())).toContain("couldn't be checked");
    expect(sign({ repayRaw: usdc(10) }, null, null, new Map())).toBeNull();
    expect(sign({ addRaw: tokens(1) }, null, null, new Map())).toBeNull();
  });
});

describe('decoding the reads', () => {
  const FEED = '0x47B87f45bD4b579c39384BfDEc9B22aF43946E23' as const;
  // NFLXc: on Aave, and not in the tape's own list of feeds.
  const NFLX: AaveReserve = { reserveId: 9, symbol: 'NFLXc', token: NVDA.token, decimals: 8, collateralFactor: 0.6, feed: FEED };
  const ok = (result: unknown) => ({ status: 'success', result });
  const reads = (over: Record<number, unknown> = {}) =>
    [ok([BigInt(1e18), false]), ok({ paused: false }), ok(FEED.toLowerCase()), ok([BigInt(1), BigInt(62e8), BigInt(0), BigInt(FRIDAY_LAST / 1000), BigInt(1)])].map((r, i) => (over[i] as typeof r) ?? r);
  const one = (over?: Record<number, unknown>, s = NFLX) => feedStatuses([s], reads(over)).get(9);

  it('uses the feed Aave named, whichever stock it is', () => {
    expect(one()).toEqual({ pausedBy: null, updatedAtMs: FRIDAY_LAST });
  });
  it('any failed read, another feed, no feed or a price of zero is no feed', () => {
    for (const i of [0, 1, 2, 3]) expect(one({ [i]: { status: 'failure' } })).toBeUndefined();
    expect(one({ 2: ok(NVDA.token) })).toBeUndefined();
    expect(one({}, { ...NFLX, feed: null })).toBeUndefined();
    for (const price of [BigInt(0), BigInt(-1)]) expect(one({ 3: ok([BigInt(1), price, BigInt(0), BigInt(1), BigInt(1)]) })).toBeUndefined();
    expect(feedStatuses([NFLX], undefined).size).toBe(0);
  });
  it('a stock Aave has frozen can’t be added, alone or with a borrow, and still backs a borrow or comes out', () => {
    const frozen = new Map([[NVDA.reserveId, { ...feedStatuses([NFLX], reads({ 1: ok({ paused: false, frozen: true }) })).get(9)! }]]);
    expect(addRefused(NVDA.reserveId, frozen)).toBe(true);
    const sign = (change: object) => signRefusal(loan(10, 700), { reserveId: NVDA.reserveId, ...change }, { feeds: frozen, base: baseAt(1) }, null, SATURDAY);
    expect(sign({ addRaw: tokens(1), borrowRaw: usdc(10) })).toContain('takes no more NVDAc');
    expect([sign({ borrowRaw: usdc(10) }), sign({ withdrawRaw: tokens(0.1) })]).toEqual([null, null]);
  });
  it('a freeze counts even when another read failed, and the price is then still unread', () => {
    for (const bad of [{ 0: { status: 'failure' } }, { 2: ok(NVDA.token) }, { 3: { status: 'failure' } }]) {
      const s = one({ 1: ok({ paused: false, frozen: true }), ...bad })!;
      const map = new Map([[NVDA.reserveId, s]]);
      expect(addRefused(NVDA.reserveId, map)).toBe(true);
      expect(feedStop(loan(10, 700), { reserveId: NVDA.reserveId, borrowRaw: usdc(1) }, map, SATURDAY)?.why).toBe('unread');
    }
  });
  it('a pause counts even when other reads failed; Aave’s is told first', () => {
    const failed = { status: 'failure' };
    expect(one({ 0: ok([BigInt(1e18), true]), 2: failed, 3: failed })?.pausedBy).toBe('Chainlink');
    expect(one({ 0: ok([BigInt(1e18), true]), 1: ok({ paused: true }) })?.pausedBy).toBe('Aave');
  });
  it('a tape that failed, was carried over or has no price is not Base’s price now', () => {
    const tape = { rows: [{ symbol: 'NVDAc', tokenUsd: 180 }, { symbol: 'AAPLc', tokenUsd: null }, { symbol: 'TSLAc', tokenUsd: 0 }], fetchedAt: SATURDAY };
    expect(basePricesOf(true, tape)).toEqual({ prices: new Map([['NVDAc', 180]]), fetchedAt: SATURDAY });
    expect([basePricesOf(false, tape), basePricesOf(true, null), basePricesOf(true, { error: 'x' }), basePricesOf(true, { ...tape, error: 'carried over' })]).toEqual([null, null, null, null]);
  });
});

describe('the hours of Chainlink’s feeds', () => {
  it('the holiday list has at least three months left: add the next year’s NYSE holidays and early closes when this fails', () => {
    // Past it the stuck-feed check and the weekend heads-up go quiet.
    expect(Date.now()).toBeLessThan(Date.UTC(LAST_LISTED_YEAR, 9, 1));
  });
  const at = (iso: string) => new Date(iso);
  it('Sunday before and after 20:00 in New York', () => {
    const before = at('2027-01-11T00:59:00Z');
    const after = at('2027-01-11T01:01:00Z');
    expect([feedsRunning(before), feedsRunning(after)]).toEqual([false, true]);
    expect(feedsResumeAt(before).toISOString()).toBe('2027-01-11T01:00:00.000Z');
    expect(feedHoursText('Aave’s stock prices', before)).toBe("Aave’s stock prices stand still until Sunday at 20:00 New York time, when Chainlink's feeds start again, before the market opens");
    expect(feedHoursText('Aave’s stock prices', after)).toContain('moving now');
  });
  it('a holiday: the evening before the next trading day (read on Base: Labor Day, Thanksgiving)', () => {
    expect(feedsResumeAt(at('2026-09-05T12:00:00Z')).toISOString()).toBe('2026-09-08T00:00:00.000Z'); // Monday 20:00, summer time
    expect(feedsResumeAt(at('2026-11-26T15:00:00Z')).toISOString()).toBe('2026-11-27T01:00:00.000Z'); // Thursday 20:00
    expect(feedHoursText('Prices', at('2027-01-01T15:00:00Z'))).toContain('Sunday at 20:00');
  });
  it('across the change to summer time it is still 20:00 there', () => {
    expect(feedsResumeAt(at('2027-03-13T15:00:00Z')).toISOString()).toBe('2027-03-15T00:00:00.000Z');
  });
  it('real quiet spells read from the feeds are not stuck', () => {
    expect(feedStuck(Date.parse('2026-09-04T15:38:00Z'), at('2026-09-07T23:59:00Z'))).toBe(false); // MSFTc over Labor Day
    expect(feedStuck(Date.parse('2026-12-28T14:34:00Z'), at('2026-12-29T14:35:00Z'))).toBe(false); // 24 hours, mid-week
  });
  it('the weekend heads-up uses the same words', () => {
    const l = { venue: 'aave' as const, collateral: [{ symbol: 'NVDAc', amount: 10, oraclePriceUsd: 200, aeroPriceUsd: 180, collateralFactor: 0.7 }], debtUsd: 700, healthFactor: 2 };
    const text = longBreakText('0x1111111111111111111111111111111111111111', [l], 'Monday', 1.2, null, new Date(SATURDAY));
    expect(text).toContain("Lenders' stock prices stand still until Sunday at 20:00 New York time");
    expect(text).toContain("at Base's price, health 1.80 (2.00 now)");
  });
});
