// The agents' off-hours gap alerts (2026-12-22): the rules, the cron's one key, and the paid route.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const fx = vi.hoisted(() => ({ saved: null as unknown, fail: false, sets: 0, gets: 0, bars: {} as Record<string, { usd: number; at: number }>, asked: [] as string[], rows: null as unknown, opens: null as unknown }));
vi.mock('server-only', () => ({}));
vi.mock('@x402/next', () => ({ withX402: (h: unknown) => h }));
vi.mock('../lib/server/x402', () => ({ x402Configured: true, getX402Server: () => ({}), X402_PAYOUT_ADDRESS: '0x0000000000000000000000000000000000000001', X402_NETWORK: 'eip155:8453', X402_PRICE: '$0.02' }));
vi.mock('../lib/server/redis', () => ({
  redis: {
    get: async () => {
      fx.gets++;
      if (fx.fail) throw new Error('down');
      return fx.saved;
    },
    set: async (_k: string, v: unknown) => {
      fx.sets++;
      fx.saved = JSON.parse(JSON.stringify(v));
    },
  },
}));
vi.mock('../lib/market/openGapsStore', () => ({ getOpenGaps: async () => fx.opens, liveRows: async () => fx.rows }));

vi.mock('../lib/market/tape', async (orig) => ({
  ...(await orig<object>()),
  fetchCashPrice: async (ticker: string) => {
    fx.asked.push(ticker);
    const b = fx.bars[ticker];
    return b ? { price: 1, asOfMs: 1, postMarketPrice: b.usd, postMarketAsOfMs: b.at } : null;
  },
}));

import { catchRefs, gapAlertsBehind, nextGapAlerts, notChecked, noteMultipliers, parseGapAlerts, selectGapAlerts, sinceShut, type SavedGapAlerts } from '../lib/market/gapAlerts';
import { getNextOpen } from '../lib/market/marketClock';
import { recordGapAlerts } from '../lib/market/gapAlertsStore';
import { precheck } from '../lib/server/x402Precheck';
import { GET } from '../app/api/v1/x402/gap-alerts/route';

const MIN = 60_000;
// Saturday 2026-12-19, noon in New York.
const SAT = Date.parse('2026-12-19T17:00:00Z');
const REF = 100;
/** A row whose token trades `bp` from the caught price; the tape's own basisBp is against another price on purpose. */
const row = (bp: number | null, o: object = {}) => ({ symbol: 'NVDAc', cashTicker: 'NVDA', onchainMidUsd: bp == null ? null : REF * (1 + bp / 10_000), basisBp: 9999, cashLastUsd: 50, cashPriceType: 'regular', cashStale: false, multiplier: 1, multiplierRead: true, depthUsd: 4_000_000, usdcDepthUsd: 2_000_000, stockDepthUsd: 2_000_000, ...o });
const refsAt = (now: number) => ({ open: getNextOpen(new Date(now)).toISOString(), prices: { NVDAc: { usd: REF, at: SAT, multiplier: 1 } } });
const start0 = (now: number, o: object = {}): SavedGapAlerts => ({ at: 0, open: '', state: {}, seen: {}, missed: {}, events: [], multipliers: { NVDAc: { open: '', value: 1 } }, refs: refsAt(now), ...o });
/** Runs the job over a list of gaps, 5 minutes apart; a run that saves nothing keeps the value before it. */
const walk = (gaps: (number | null | object)[], start = SAT, prev: SavedGapAlerts = start0(start)) =>
  gaps.reduce<SavedGapAlerts>((s, g, i) => nextGapAlerts(s, [(typeof g === 'object' && g ? g : row(g as number)) as never], start + i * 5 * MIN) ?? s, prev);
const at = (s: SavedGapAlerts, level: number) => s.events.filter((e) => e.levelBp === level);

describe('nextGapAlerts', () => {
  it('alerts once per level passed, against the price caught before the break, never the tape’s own gap', () => {
    const s = walk([50, 162.44, 170, 320]);
    expect(at(s, 100)).toHaveLength(1);
    expect(at(s, 150)).toEqual([{ ts: SAT + 5 * MIN, symbol: 'NVDAc', levelBp: 150, gapBp: 162.4, widestBp: 320, refUsd: REF, refAt: SAT, depthUsd: 4_000_000, after: 'weekend' }]);
    expect(at(s, 300)[0].ts).toBe(SAT + 15 * MIN);
    expect(at(s, 500)).toHaveLength(0);
  });
  it('alerts again only after falling to 80% of the level, or on the other side', () => {
    expect(at(walk([160, 125, 160]), 150)).toHaveLength(1);
    expect(at(walk([160, 119, 160]), 150)).toHaveLength(2);
    expect(at(walk([160, -160]), 150).map((e) => e.gapBp)).toEqual([160, -160]);
  });
  it('keeps the widest gap while an alert’s level is still past, then starts again with the next alert', () => {
    const widest = (gaps: (number | null | object)[], level: number) => at(walk(gaps), level).map((e) => e.widestBp);
    expect(widest([-160, -400, -170], 150)).toEqual([-400]);
    // Between 80% and 100% of the level the alert is still open; at 80% it is over, and later gaps are the next one's.
    expect(widest([160, 125, 250, 110, 155, 900], 150)).toEqual([250, 900]);
    expect(widest([160, -170, -200], 150)).toEqual([160, -200]);
    // A reading that can't be trusted, and a gap past the top level.
    expect(widest([160, row(900, { depthUsd: 200_000 }), row(900, { multiplierRead: false })], 150)).toEqual([160]);
    expect(widest([600, 2_000], 500)).toEqual([2000]);
  });
  it('the widest gap keeps growing over a whole weekend, past 4 am on Saturday, to pre-market on Monday', () => {
    const fri = Date.parse('2026-12-19T02:00:00Z');
    let s = walk([160], fri);
    for (const [t, bp] of [['2026-12-19T09:05:00Z', 200], ['2026-12-20T17:00:00Z', 450], ['2026-12-21T08:55:00Z', 170]] as const) s = nextGapAlerts(s, [row(bp)] as never, Date.parse(t))!;
    expect(at(s, 150).map((e) => e.widestBp)).toEqual([450]);
  });
  it('an alert dropped from the saved list while its level is still past: no crash, no repeat, and no other alert grows', () => {
    const s = walk([160]);
    const other = { ...s.events[0], symbol: 'AAPLc' };
    for (const events of [[], [other]]) expect(walk([400], SAT + 5 * MIN, { ...s, events }).events.filter((e) => e.levelBp <= 150)).toEqual(events);
    // By the cap: 1,500 newer alerts push it out, and the next run goes on without it.
    const full = walk([170], SAT + 5 * MIN, { ...s, events: [...s.events, ...Array.from({ length: 1500 }, () => other)] });
    expect(full.events).toHaveLength(1500);
    expect(at(walk([180], SAT + 10 * MIN, full), 150).some((e) => e.symbol === 'NVDAc')).toBe(false);
  });
  it('the widest gap: an older night’s alert never grows, nor one saved without it', () => {
    const s = walk([160]);
    const monday = Date.parse('2026-12-22T02:00:00Z');
    expect(at(walk([300], monday, { ...s, refs: refsAt(monday) }), 150).map((e) => e.widestBp)).toEqual([160, 300]);
    const old = { ...s, events: s.events.map(({ widestBp: _, ...e }) => e) };
    expect(at(walk([400], SAT + 5 * MIN, old), 150).map((e) => e.widestBp)).toEqual([undefined]);
    expect(s.events[0].widestBp).toBe(160); // the saved value passed in is never changed
  });
  it('a reading that can’t be trusted neither alerts nor re-arms', () => {
    for (const bad of [row(null), row(5, { depthUsd: null }), row(5, { depthUsd: 200_000 }), row(5, { usdcDepthUsd: 10 }), row(5, { multiplierRead: false })]) {
      expect(at(walk([160, bad, 160]), 150)).toHaveLength(1);
    }
    for (const bad of [row(900, { depthUsd: 200_000 }), row(900, { usdcDepthUsd: 10 }), row(900, { multiplierRead: false })]) expect(walk([bad]).events).toHaveLength(0);
  });
  it('a real move has no upper limit', () => {
    expect(at(walk([-3_300]), 500).map((e) => e.gapBp)).toEqual([-3300]);
    expect(at(walk([6_000]), 500).map((e) => e.gapBp)).toEqual([6000]);
  });
  it('a split or dividend while the market is shut: not checked, however far the token trades from it', () => {
    // 8-for-1 with the token 2% under: the ratio is nowhere near a whole number, the changed multiplier says it.
    for (const bad of [row(0, { onchainMidUsd: 12.25, multiplier: 8 }), row(200, { multiplier: 1.005 })]) {
      const s = walk([bad, bad]);
      expect(s.events).toEqual([]);
      expect(s.seen).toEqual({});
    }
  });
  it('remembers the stretches nobody checked', () => {
    const run = (prev: SavedGapAlerts, now: number) => nextGapAlerts({ ...prev, refs: refsAt(now) }, [row(0)] as never, now)!;
    // Runs 5 minutes apart: nothing missed. An outage of 6 hours: one stretch, kept after the job is back.
    const ok = run(start0(SAT, { seen: { NVDAc: SAT - 5 * MIN } }), SAT);
    expect(ok.missed).toEqual({});
    const back = run(ok, SAT + 6 * 60 * MIN);
    expect(back.missed).toEqual({ NVDAc: [{ from: SAT, to: SAT + 6 * 60 * MIN }] });
    expect(run(back, SAT + 6 * 60 * MIN + 5 * MIN).missed.NVDAc).toHaveLength(1);
    // Good to Monday 4 am, the next good run Wednesday 1 am in New York: Monday night and the start of Tuesday's.
    const mon = Date.parse('2026-12-21T08:55:00Z');
    const wed = run(start0(mon, { seen: { NVDAc: mon } }), Date.parse('2026-12-23T06:00:00Z'));
    expect(wed.missed.NVDAc).toEqual([
      { from: Date.parse('2026-12-22T01:00:00Z'), to: Date.parse('2026-12-22T09:00:00Z') },
      { from: Date.parse('2026-12-23T01:00:00Z'), to: Date.parse('2026-12-23T06:00:00Z') },
    ]);
    // An ordinary day between two nights is not a miss; the first run ever is.
    expect(run(start0(mon, { seen: { NVDAc: mon } }), Date.parse('2026-12-22T01:05:00Z')).missed).toEqual({});
    expect(run(start0(SAT), SAT).missed.NVDAc.length).toBeGreaterThan(0);
  });
  it('a new break starts afresh with its own prices, and alerts are dropped after 7 days', () => {
    const s = walk([160]);
    const monday = Date.parse('2026-12-22T02:00:00Z');
    expect(nextGapAlerts(s, [row(160)] as never, monday)).toBeNull(); // the weekend's price is not this night's
    const next = walk([160], monday, { ...s, refs: refsAt(monday) });
    expect(at(next, 150).map((e) => e.after)).toEqual(['weekend', 'overnight']);
    const later = SAT + 7 * 86_400_000 + MIN;
    expect(at(walk([50], later, { ...s, refs: refsAt(later) }), 150)).toHaveLength(0);
  });
  it('saves nothing when under half the stocks could be read, so the job reads as behind', () => {
    const rows = (n: number) => [row(160), ...Array.from({ length: n }, (_, i) => row(null, { symbol: `X${i}` }))] as never;
    const start = start0(SAT);
    for (const x of ['X0', 'X1']) start.refs.prices[x] = { usd: REF, at: SAT, multiplier: 1 };
    expect(nextGapAlerts(start, rows(2), SAT)).toBeNull();
    expect(nextGapAlerts(start, rows(1), SAT)?.at).toBe(SAT);
  });
  it('changed multipliers are not failed reads: the other stocks still alert, and a night with nothing else is still checked', () => {
    const start = start0(SAT);
    for (const x of ['X0', 'X1']) start.refs.prices[x] = { usd: REF, at: SAT, multiplier: 1 };
    const moved = ['X0', 'X1'].map((symbol) => row(0, { symbol, multiplier: 1.005 }));
    const s = nextGapAlerts(start, [row(300), ...moved] as never, SAT)!;
    expect(at(s, 300).map((e) => e.symbol)).toEqual(['NVDAc']);
    expect(Object.keys(notChecked(s, ['NVDAc', 'X0', 'X1'], SAT - 60 * MIN, SAT))).toEqual(expect.arrayContaining(['X0', 'X1']));
    expect(nextGapAlerts(start0(SAT), [row(300, { multiplier: 1.005 })] as never, SAT)).toMatchObject({ at: SAT, events: [], seen: {} });
    // The chain down for the one stock left is still a failed run.
    expect(nextGapAlerts(start, [row(null), ...moved] as never, SAT)).toBeNull();
    expect(nextGapAlerts(start, [row(300, { multiplierRead: false }), ...moved] as never, SAT)).toBeNull();
  });
  it('a stock missed for hours or a whole night still shows once it reads again, while the others were fine', () => {
    const MU = (o: object = {}) => row(0, { symbol: 'MUc', ...o });
    const refs2 = (now: number) => { const r = refsAt(now); return { ...r, prices: { ...r.prices, MUc: { ...r.prices.NVDAc } } }; };
    const run = (prev: SavedGapAlerts, nvda: object, now: number) => nextGapAlerts({ ...prev, refs: refs2(now) }, [nvda, MU()] as never, now)!;
    const mon8pm = Date.parse('2026-12-22T01:00:00Z');
    let s = start0(mon8pm, { seen: { NVDAc: Date.parse('2026-12-21T08:55:00Z'), MUc: Date.parse('2026-12-21T08:55:00Z') } });
    // Monday night: NVDAc's multiplier changed after its price was caught. Tuesday 8 pm: both read.
    for (let t = mon8pm; t < mon8pm + 8 * 60 * MIN; t += 5 * MIN) s = run(s, row(300, { multiplier: 1.01 }), t);
    const during = notChecked(s, ['NVDAc', 'MUc'], mon8pm, s.at);
    expect(during).toEqual({ NVDAc: [{ from: mon8pm, to: mon8pm + 8 * 60 * MIN - 5 * MIN }] });
    s = run(s, row(0), mon8pm + 24 * 60 * MIN);
    expect(notChecked(s, ['NVDAc', 'MUc'], mon8pm, s.at)).toEqual({ NVDAc: [{ from: mon8pm, to: mon8pm + 8 * 60 * MIN }] });
    expect(notChecked(s, ['NVDAc'], mon8pm + 9 * 60 * MIN, s.at)).toEqual({}); // before the caller's since
  });
});

describe('catchRefs (just after the shut)', () => {
  const T = Date.parse('2026-12-22T01:00:00Z'); // Monday 8 pm in New York
  const ah = (usd: number, o: object = {}) => ({ cashLastUsd: usd, cashPriceType: 'after-hours', cashAsOfMs: T - 2 * MIN, onchainMidUsd: usd, ...o });
  const evening = (o: object = {}, prev: SavedGapAlerts | null = null) => noteMultipliers(prev, [row(0, o), ...Array.from({ length: 5 }, (_, i) => row(0, { symbol: `X${i}` }))] as never, T - 15 * MIN);
  const caught = (prev: SavedGapAlerts | null, o: object) => catchRefs(prev, [row(0, o)] as never, T).refs.prices.NVDAc;
  it('takes only an after-hours trade in the last 10 minutes, from a token not a split apart', () => {
    expect(caught(evening(), ah(288))).toEqual({ usd: 288, at: T - 2 * MIN, multiplier: 1 });
    for (const bad of [{ cashPriceType: 'regular' }, { cashAsOfMs: T - 11 * MIN }, { cashAsOfMs: null }, { cashStale: true }, { multiplierRead: false }, { cashLastUsd: null }, { onchainMidUsd: 325 / 8 }, { onchainMidUsd: null }]) {
      expect(caught(evening(), ah(325, bad))).toBeUndefined();
    }
  });
  it('a dividend that lands around the shut is never a gap, whichever side of the price it falls', () => {
    const night = T + 5 * MIN;
    const after = { onchainMidUsd: 100 / 1.015, multiplier: 1.015 };
    const run = (s: SavedGapAlerts) => nextGapAlerts(catchRefs(s, [row(0, ah(100, after)), row(0, { symbol: 'X0', ...ah(100) })] as never, T), [row(0, after), row(0, { symbol: 'X0' })] as never, night)!;
    // Between the last evening run and the catch; and between two evening runs, where the first reading stays.
    for (const s of [evening(), noteMultipliers(evening(), [row(0, after)] as never, T - 5 * MIN)]) {
      expect(run(s).events).toEqual([]);
      expect(run(s).seen).toEqual({ X0: night });
    }
    // No reading this evening: an older one that is unchanged will do, a changed or missing one won't.
    const older = noteMultipliers(null, [row(0)] as never, T - 3 * 86_400_000);
    expect(nextGapAlerts(catchRefs(older, [row(0, ah(100))] as never, T), [row(160)] as never, night)?.events).toHaveLength(2);
    expect(run(noteMultipliers(older, [row(0, { symbol: 'X0' })] as never, T - 5 * MIN)).events).toEqual([]);
    expect(caught(null, ah(100))).toBeUndefined();
    // The next evening takes the new multiplier.
    expect(noteMultipliers(evening(), [row(0, after)] as never, T + 23 * 60 * MIN + 45 * MIN).multipliers.NVDAc.value).toBe(1.015);
    expect(evening({ multiplierRead: false }).multipliers.NVDAc).toBeUndefined();
  });
  it('the first review’s case: a stock that fell after hours, with its token beside it, is no alert', () => {
    const s = catchRefs(evening(), [row(0, ah(288))] as never, T);
    const night = nextGapAlerts(s, [row(0, { onchainMidUsd: 288.2, cashLastUsd: 325, basisBp: -1132 })] as never, Date.parse('2026-12-22T01:05:00Z'))!;
    expect(night.at).toBeGreaterThan(0);
    expect(night.events).toEqual([]);
  });
  it('stocks without a price, or with a thin pool, don’t stop the night; unreadable ones do', () => {
    const others = (o: object) => Array.from({ length: 5 }, (_, i) => row(0, { symbol: `X${i}`, ...o }));
    const s = catchRefs(evening(), [row(0, ah(100)), ...others(ah(100))] as never, T);
    const alone = catchRefs(evening(), [row(0, ah(100))] as never, T);
    const night = Date.parse('2026-12-22T01:05:00Z');
    expect(nextGapAlerts(s, [row(0), ...others({ depthUsd: 10_000 })] as never, night)?.at).toBe(night);
    const some = nextGapAlerts(alone, [row(300), ...others({})] as never, night)!;
    expect(at(some, 300)).toHaveLength(1);
    expect(Object.keys(notChecked({ ...some, at: night + 60 * MIN, seen: { NVDAc: night + 60 * MIN } }, ['NVDAc', 'X0'], night - MIN, night + 60 * MIN))).toEqual(['X0']);
    expect(nextGapAlerts(start0(night, { refs: { open: '', prices: {} } }), [row(0)] as never, night)).toBeNull();
    expect(nextGapAlerts(s, [row(0), ...others({ onchainMidUsd: null })] as never, night)).toBeNull();
    expect(nextGapAlerts(s, [row(0), ...others({ depthUsd: null })] as never, night)).toBeNull();
    expect(nextGapAlerts(s, others({ depthUsd: 10_000 }) as never, night)).toBeNull();
  });
});

describe('recordGapAlerts (the cron)', () => {
  beforeEach(() => Object.assign(fx, { saved: start0(SAT), fail: false, sets: 0, gets: 0, bars: {}, asked: [] }));
  const tape = { rows: [row(160)] } as never;
  it('works only while the market is fully shut or in the 20 minutes before, and not from a carried-over tape', async () => {
    expect(await recordGapAlerts(tape, Date.parse('2026-12-21T16:00:00Z'))).toBeNull(); // open
    expect(await recordGapAlerts(tape, Date.parse('2026-12-21T22:00:00Z'))).toBeNull(); // 5 pm, after-hours
    expect(await recordGapAlerts({ rows: [row(160)], error: 'old' } as never, SAT)).toBeNull();
    expect(fx.gets + fx.sets).toBe(0);
    expect(await recordGapAlerts(tape, SAT)).toBe(2);
    expect(await recordGapAlerts(tape, SAT + 5 * MIN)).toBe(0);
    expect([fx.gets, fx.sets]).toEqual([2, 2]);
  });
  it('notes the multipliers from 7:40 pm, then measures the night against the last trades, asked for once the market shut', async () => {
    const utc = (hhmm: string) => Date.parse(`2026-12-22T${hhmm}:00Z`); // 01:00 is 8 pm in New York
    // The evening's own price is on the row and is never used: the stock moved after it.
    const evening = { rows: [row(0, { cashLastUsd: 97, cashPriceType: 'after-hours', cashAsOfMs: utc('00:54') }), row(0, { symbol: 'NIOc', cashTicker: 'NIO', depthUsd: 10_000 })] } as never;
    const night = { rows: [row(160), row(0, { symbol: 'NIOc', cashTicker: 'NIO', depthUsd: 10_000 })] } as never;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    fx.saved = null;
    expect(await recordGapAlerts(evening, utc('00:30'))).toBeNull(); // too early
    expect(await recordGapAlerts(evening, utc('00:55'))).toBe('multipliers');
    expect(fx.saved).toMatchObject({ at: 0, refs: { prices: {} } });
    fx.bars = { NVDA: { usd: REF, at: utc('00:59') } };
    expect(await recordGapAlerts(night, utc('01:00'))).toBeNull(); // its last minute may not be in yet
    expect(fx.asked).toEqual([]);
    // Yahoo fails for a run, then has only an older trade: no alert against the evening's price, and it asks again.
    fx.bars = {};
    expect(await recordGapAlerts(night, utc('01:05'))).toBeNull();
    fx.bars = { NVDA: { usd: REF, at: utc('00:40') } };
    expect(await recordGapAlerts(night, utc('01:10'))).toBeNull();
    fx.bars = { NVDA: { usd: REF, at: utc('00:59') } };
    expect(await recordGapAlerts(night, utc('01:15'))).toBe(2);
    expect((fx.saved as SavedGapAlerts).events[0]).toMatchObject({ refUsd: REF, refAt: utc('00:59') });
    expect(await recordGapAlerts(night, utc('01:20'))).toBe(0);
    expect(fx.asked).toEqual(['NVDA', 'NVDA', 'NVDA']); // never for a thin pool, nor once it has the price
    err.mockRestore();
  });
  it('one stock’s failed read doesn’t stop the others, and is asked for again, for 4 hours', async () => {
    const at8 = Date.parse('2026-12-22T01:00:00Z');
    const rows = { rows: [row(160), row(300, { symbol: 'MUc', cashTicker: 'MU' })] } as never;
    const start = start0(at8, { multipliers: { NVDAc: { open: '', value: 1 }, MUc: { open: '', value: 1 } }, refs: { open: '', prices: {} } });
    fx.saved = start;
    fx.bars = { NVDA: { usd: REF, at: at8 - MIN } };
    expect(await recordGapAlerts(rows, at8 + 5 * MIN)).toBe(2);
    expect((fx.saved as SavedGapAlerts).seen).toEqual({ NVDAc: at8 + 5 * MIN });
    fx.bars.MU = { usd: 103, at: at8 - MIN };
    expect(await recordGapAlerts(rows, at8 + 10 * MIN)).toBe(0); // it had moved with its token
    expect((fx.saved as SavedGapAlerts).seen.MUc).toBe(at8 + 10 * MIN);
    fx.saved = start;
    fx.asked = [];
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await recordGapAlerts(rows, at8 + 5 * 60 * MIN)).toBeNull();
    expect(fx.asked).toEqual([]);
    err.mockRestore();
  });
  it('a failed read never overwrites the saved alerts', async () => {
    fx.fail = true;
    await expect(recordGapAlerts(tape, SAT)).rejects.toThrow();
    expect(fx.sets).toBe(0);
  });
});

describe('parseGapAlerts', () => {
  const parse = (q: string) => parseGapAlerts(new URLSearchParams(q), (s) => (/^(nvdac|antc)$/i.test(s) ? (/^n/i.test(s) ? 'NVDAc' : 'ANTc') : null), SAT);
  it('defaults to 150 bp over the last day, and never looks back past 7 days', () => {
    expect(parse('')).toEqual({ symbols: [], minBp: 150, since: SAT - 86_400_000 });
    expect(parse('symbols=nvdac,NVDAc&minBp=300&since=1600000000000')).toEqual({ symbols: ['NVDAc'], minBp: 300, since: SAT - 7 * 86_400_000 });
  });
  it('refuses a level that has no alerts, seconds, the future and unknown stocks', () => {
    expect(parse('minBp=120')).toMatch(/minBp must be one of: 100, 150/);
    expect(parse(`since=${SAT / 1000}`)).toMatch(/epoch milliseconds/);
    expect(parse(`since=${SAT + 3_600_000}`)).toMatch(/not in the future/);
    expect(parse('symbols=ZZZ')).toBe('unknown symbol: ZZZ');
  });
  it('runs before the paywall', () => {
    expect(precheck('gap-alerts', new URLSearchParams('minBp=120'))).toMatch(/minBp/);
    expect(precheck('gap-alerts', new URLSearchParams('symbols=NVDAc&minBp=100'))).toBeNull();
    expect(precheck('gap-alerts', new URLSearchParams('symbol=NVDAc'))).toMatch(/unknown parameter: symbol/);
    // A list sent as a repeated parameter would answer for its first stock alone, on any paid route.
    expect(precheck('gap-alerts', new URLSearchParams('symbols=NVDAc&symbols=AAPLc'))).toMatch(/symbols was given more than once/);
    expect(precheck('plan', new URLSearchParams('symbols=NVDAc&symbols=AAPLc&budgetUsd=100'))).toMatch(/more than once/);
  });
});

describe('sinceShut', () => {
  const refs = refsAt(SAT);
  const later = { cashAsOfMs: SAT + 60 * MIN, cashPriceType: 'pre-market' };
  it('the stock fell to meet its token: the gap is gone, both moved', () => {
    expect(sinceShut(row(-160, { cashLastUsd: 98.2, ...later }) as never, refs, SAT + 60 * MIN)).toEqual({ refUsd: REF, refAt: SAT, stockBp: -180, tokenBp: -160 });
  });
  it('no stock move until it trades again, or from a stale price', () => {
    for (const o of [{ cashLastUsd: 98, cashAsOfMs: SAT }, { cashLastUsd: 98, cashAsOfMs: null }, { cashLastUsd: null, cashAsOfMs: SAT + MIN }, { cashLastUsd: 98, ...later, cashStale: true }]) {
      expect(sinceShut(row(-160, o) as never, refs, SAT + 60 * MIN)).toMatchObject({ stockBp: null, tokenBp: -160 });
    }
  });
  it('null without a price from the shut, an unread token or multiplier, or a split since', () => {
    expect(sinceShut(undefined, refs, SAT)).toBeNull();
    expect(sinceShut(row(1, { symbol: 'AAPLc' }) as never, refs, SAT + 60 * MIN)).toBeNull();
    for (const bad of [row(null), row(1, { multiplierRead: false }), row(1, { multiplier: 8 })]) expect(sinceShut({ ...bad, ...later } as never, refs, SAT + 60 * MIN)).toBeNull();
  });
  it('only from the latest shut: last night’s price is not tonight’s, before the new one is caught or if it never is', () => {
    // Monday 8 pm's price, read by day on Tuesday (fine) and after Tuesday's shut (not).
    const mon = { open: '2026-12-22T14:30:00.000Z', prices: { NVDAc: { usd: REF, at: Date.parse('2026-12-22T00:59:00Z'), multiplier: 1 } } };
    const r = (t: string) => row(-160, { cashLastUsd: 98, cashAsOfMs: Date.parse(t) }) as never;
    for (const t of ['2026-12-22T01:06:00Z', '2026-12-22T09:30:00Z', '2026-12-22T16:00:00Z', '2026-12-23T00:58:00Z']) expect(sinceShut(r('2026-12-22T09:01:00Z'), mon, Date.parse(t)), t).not.toBeNull();
    for (const t of ['2026-12-23T01:03:00Z', '2026-12-23T08:00:00Z', '2026-12-23T12:00:00Z']) expect(sinceShut(r('2026-12-22T21:00:00Z'), mon, Date.parse(t)), t).toBeNull();
  });
  it('null when the stock’s price has counted a split and the token’s multiplier has not, or the other way round', () => {
    expect(sinceShut(row(0, { cashLastUsd: 12.5, ...later }) as never, refs, SAT + 60 * MIN)).toBeNull();
    expect(sinceShut(row(0, { cashLastUsd: 1000, ...later }) as never, refs, SAT + 60 * MIN)).toBeNull();
    // A real fall that both show is not a split.
    expect(sinceShut(row(-4_000, { cashLastUsd: 61, ...later }) as never, refs, SAT + 60 * MIN)).toMatchObject({ stockBp: -3900, tokenBp: -4000 });
  });
});

describe('gapAlertsBehind', () => {
  const utc = (t: string) => Date.parse(t);
  it('while shut: no good run in the last 20 minutes', () => {
    expect(gapAlertsBehind({ at: SAT - 5 * MIN }, SAT)).toBe(false);
    expect(gapAlertsBehind({ at: SAT - 30 * MIN }, SAT)).toBe(true);
    expect(gapAlertsBehind({ at: 0 }, SAT)).toBe(true);
  });
  it('by day: the end of last night must have been checked', () => {
    // Monday 4 am in New York is 09:00 UTC.
    for (const now of ['2026-12-21T09:05:00Z', '2026-12-21T15:00:00Z', '2026-12-22T00:55:00Z']) {
      expect(gapAlertsBehind({ at: utc('2026-12-21T08:55:00Z') }, utc(now)), now).toBe(false);
      expect(gapAlertsBehind({ at: utc('2026-12-21T02:00:00Z') }, utc(now)), now).toBe(true);
    }
  });
  it('the first 20 minutes of a new break wait for its first run', () => {
    const lastNight = { at: utc('2026-12-21T08:55:00Z') };
    expect(gapAlertsBehind(lastNight, utc('2026-12-22T01:10:00Z'))).toBe(false);
    expect(gapAlertsBehind(lastNight, utc('2026-12-22T01:45:00Z'))).toBe(true);
  });
});

describe('/api/v1/x402/gap-alerts', () => {
  let ip = 0;
  const call = (q = '') => GET(new NextRequest(`https://afterbook.app/api/v1/x402/gap-alerts${q}`, { headers: { 'x-forwarded-for': `198.18.2.${++ip}` } }));
  const event = (o: object = {}) => ({ ts: Date.now() - 60 * MIN, symbol: 'NVDAc', levelBp: 150, gapBp: 162.4, refUsd: REF, refAt: SAT, depthUsd: 4_000_000, after: 'weekend', ...o });
  beforeEach(() => {
    fx.fail = false;
    vi.useFakeTimers({ now: SAT, toFake: ['Date'] });
    fx.rows = [{ symbol: 'NVDAc', basisBp: 90.04, onchainMidUsd: 101, multiplier: 1, cashPriceType: 'regular', cashStale: false, thinPool: false }];
    fx.opens = { stocks: { NVDAc: { summary: { all: { opens: 21 } } } } };
    fx.saved = { at: Date.now(), open: 'x', state: {}, seen: { NVDAc: Date.now() }, multipliers: {}, refs: refsAt(Date.now()), missed: {}, events: [event({ levelBp: 100 }), event(), event({ symbol: 'ANTc' }), event({ ts: Date.now() - 48 * 60 * MIN })] };
  });
  afterAll(() => vi.useRealTimers());
  it('gives the new alerts at this level, the gap now, the past opens, and where to start next time', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const b = await res.json();
    expect(b.alerts).toHaveLength(1);
    expect(b.alerts[0]).toMatchObject({ symbol: 'NVDAc', levelBp: 150, widestBp: null }); // saved before widestBp existed
    expect(b.stocks).toEqual({ NVDAc: { now: { gapBp: 100, against: 'after-hours', stale: false, thinPool: false }, noPriceReason: null, sinceShut: { refUsd: REF, refAt: SAT, stockBp: null, tokenBp: 100 }, past: { all: { opens: 21 } } } });
    expect(b.nextSince).toBe((fx.saved as { at: number }).at);
    expect(b.note).toMatch(/not a forecast/);
    expect(b.notChecked.NIOc.length).toBeGreaterThan(0);
    expect(b.notChecked).not.toHaveProperty('NVDAc');
    expect(b.notChecked).not.toHaveProperty('ANTc'); // held, not asked for
    // Passing nextSince back: nothing new, not charged.
    const again = await call(`?since=${b.nextSince}`);
    expect(again.status).toBe(422);
    expect(await again.json()).toMatchObject({ alerts: [], charged: false, nextSince: b.nextSince });
  });
  it('a missed stretch after since is in the answer, charged or not; one before it is not', async () => {
    const missed = { NVDAc: [{ from: SAT - 5 * 3_600_000, to: SAT - 3 * 3_600_000 }] };
    fx.saved = { ...(fx.saved as object), missed };
    const b = await (await call('?minBp=500')).json();
    expect(b).toMatchObject({ alerts: [], charged: false, notChecked: missed });
    expect((await (await call(`?since=${SAT - 2 * 3_600_000}`)).json()).notChecked).not.toHaveProperty('NVDAc');
  });
  it('an unread multiplier leaves now null, day or night', async () => {
    fx.rows = [{ ...(fx.rows as object[])[0], multiplierRead: false }];
    expect((await (await call()).json()).stocks.NVDAc.now).toBeNull();
    vi.setSystemTime(Date.parse('2026-12-21T16:00:00Z'));
    fx.saved = { ...(fx.saved as object), at: Date.parse('2026-12-21T08:55:00Z') };
    expect((await (await call(`?since=${SAT - 2 * 3_600_000}`)).json()).stocks.NVDAc.now).toBeNull();
  });
  it('while the market is open, now is the live gap', async () => {
    vi.setSystemTime(Date.parse('2026-12-21T16:00:00Z'));
    fx.rows = [{ ...(fx.rows as object[])[0], cashLastUsd: 100.1, cashAsOfMs: Date.now() - MIN }];
    fx.saved = { ...(fx.saved as object), at: Date.parse('2026-12-21T08:55:00Z') };
    expect((await (await call(`?since=${SAT - 2 * 3_600_000}`)).json()).stocks.NVDAc.now).toEqual({ gapBp: 90, against: 'regular', stale: false, thinPool: false });
  });
  it('the widest gap, and by day how far the stock and its token each moved since the shut', async () => {
    const now = Date.parse('2026-12-21T12:00:00Z'); // pre-market
    vi.setSystemTime(now);
    fx.rows = [{ ...(fx.rows as object[])[0], basisBp: 5, onchainMidUsd: 98.05, cashLastUsd: 98, cashAsOfMs: now - MIN, cashPriceType: 'pre-market' }];
    fx.saved = { ...(fx.saved as object), at: Date.parse('2026-12-21T08:55:00Z'), events: [event({ ts: SAT, widestBp: -229 })] };
    const b = await (await call(`?since=${SAT - MIN}`)).json();
    expect(b.alerts[0].widestBp).toBe(-229);
    expect(b.stocks.NVDAc).toMatchObject({ now: { gapBp: 5, against: 'pre-market' }, sinceShut: { refUsd: REF, stockBp: -200, tokenBp: -195 } });
  });
  it('since at an alert’s refAt gives that night’s alerts again, as the docs tell agents to ask', async () => {
    const refAt = Date.now() - 2 * 60 * MIN;
    fx.saved = { ...(fx.saved as object), events: [event({ ts: refAt - 60 * MIN }), event({ refAt, widestBp: 290 })] };
    expect((await (await call(`?since=${refAt}`)).json()).alerts.map((a: { widestBp: number }) => a.widestBp)).toEqual([290]);
  });
  it('from 4 am to the first pre-market trade, now is against the last after-hours price, not the 4 pm close', async () => {
    vi.setSystemTime(Date.parse('2026-12-21T09:01:00Z'));
    // The stock closed at 103.1, fell to 100 after hours, and the token sits at 100: no gap.
    const quiet = { ...(fx.rows as object[])[0], basisBp: -300, onchainMidUsd: 100, cashLastUsd: 103.1, cashAsOfMs: SAT - 4 * 3_600_000, cashPriceType: 'regular' };
    fx.saved = { ...(fx.saved as object), at: Date.parse('2026-12-21T08:55:00Z') };
    const ask = async (r: object) => {
      fx.rows = [r];
      return (await (await call(`?since=${SAT - 2 * 3_600_000}`)).json()).stocks.NVDAc;
    };
    expect(await ask(quiet)).toMatchObject({ now: { gapBp: 0, against: 'after-hours', stale: false }, sinceShut: { stockBp: null, tokenBp: 0 } });
    // Traded: its own price. A stale price keeps its flag. No price from the shut: the close, and it says so.
    expect((await ask({ ...quiet, basisBp: 7, cashLastUsd: 99.93, cashAsOfMs: Date.now(), cashPriceType: 'pre-market' })).now).toMatchObject({ gapBp: 7, against: 'pre-market' });
    expect((await ask({ ...quiet, cashStale: true })).now).toMatchObject({ gapBp: -300, stale: true });
    fx.saved = { ...(fx.saved as object), refs: { open: '', prices: {} } };
    expect(await ask(quiet)).toMatchObject({ now: { gapBp: -300, against: 'regular' }, sinceShut: null });
  });
  it('the stock’s price unreadable, by day or before the open: now is null, never "not traded yet"', async () => {
    const failed = { ...(fx.rows as object[])[0], basisBp: null, onchainMidUsd: 98, cashLastUsd: null, cashAsOfMs: null };
    fx.saved = { ...(fx.saved as object), at: Date.parse('2026-12-21T08:55:00Z') };
    for (const t of ['2026-12-21T09:01:00Z', '2026-12-21T16:00:00Z', '2026-12-21T22:00:00Z']) {
      vi.setSystemTime(Date.parse(t));
      fx.rows = [failed];
      expect((await (await call(`?since=${SAT - 2 * 3_600_000}`)).json()).stocks.NVDAc, t).toMatchObject({ now: null, sinceShut: { stockBp: null, tokenBp: -200 } });
    }
    // Shut: the stock's price isn't needed.
    vi.setSystemTime(SAT);
    expect((await (await call()).json()).stocks.NVDAc.now).toMatchObject({ gapBp: -200, against: 'after-hours' });
  });
  it('a price from before the shut, at the open or late in pre-market, is not "not traded yet": now is null', async () => {
    // Traded down to 98 in pre-market with its token, then the tape falls back to yesterday's 4 pm price.
    const fellBack = { ...(fx.rows as object[])[0], basisBp: -200, onchainMidUsd: 98, cashLastUsd: 100, cashAsOfMs: SAT - 4 * 3_600_000, cashPriceType: 'regular' };
    fx.saved = { ...(fx.saved as object), at: Date.parse('2026-12-21T08:55:00Z') };
    for (const [t, now] of [['2026-12-21T12:55:00Z', { gapBp: -200, against: 'after-hours' }], ['2026-12-21T13:05:00Z', null], ['2026-12-21T14:30:20Z', null]] as const) {
      vi.setSystemTime(Date.parse(t));
      fx.rows = [fellBack];
      const s = (await (await call(`?since=${SAT - 2 * 3_600_000}`)).json()).stocks.NVDAc;
      expect(s.sinceShut.stockBp, t).toBeNull();
      if (now) expect(s.now, t).toMatchObject(now);
      else expect(s.now, t).toBeNull();
    }
  });
  it('a held new listing only when named', async () => {
    expect((await (await call('?symbols=ANTc')).json()).alerts.map((a: { symbol: string }) => a.symbol)).toEqual(['ANTc']);
    expect(selectGapAlerts(fx.saved as never, { symbols: [], minBp: 150, since: 0 }, (s) => s === 'ANTc').every((a) => a.symbol !== 'ANTc')).toBe(true);
  });
  it('a job that stopped still gives the alerts it saved, then a 503', async () => {
    const at = SAT - 40 * MIN;
    fx.saved = { ...(fx.saved as object), at, seen: { NVDAc: at } };
    const b = await (await call()).json();
    expect(b.alerts).toHaveLength(1);
    expect(b.nextSince).toBe(at);
    expect(b.notChecked.NVDAc).toEqual([{ from: at, to: SAT }]);
    expect((await call(`?since=${b.nextSince}`)).status).toBe(503);
  });
  it('nextSince is never past the last run, whatever the caller’s clock says', async () => {
    fx.saved = { ...(fx.saved as object), at: SAT - 4 * MIN };
    expect((await (await call(`?since=${SAT + 50_000}`)).json()).nextSince).toBe(SAT - 4 * MIN);
  });
  it('never saved, or Redis down: a 503, never "nothing new"', async () => {
    fx.saved = null;
    expect((await call()).status).toBe(503);
    fx.fail = true;
    expect((await call()).status).toBe(503);
  });
  it('the live gap or the past opens missing leaves them null, with the alerts still there', async () => {
    fx.rows = null;
    fx.opens = null;
    expect((await (await call()).json()).stocks).toEqual({ NVDAc: { now: null, noPriceReason: null, sinceShut: null, past: null } });
  });
});
