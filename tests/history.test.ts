import { describe, expect, it } from 'vitest';
import { getStock } from '../lib/stocks/tokens';
import type { CorporateAction } from '../lib/stocks/multiplierActions';
import type { TapeRow } from '../lib/market/tape';
import type { WalletTrade } from '../lib/swap/profit';
import { dayKey, dayName, timeOf, tradesByDay, tradeShares } from '../lib/swap/history';

// Plan task 29 (2026-12-29): Simple's History page.
const KYIV = 'Europe/Kyiv';
const at = (iso: string) => Date.parse(iso);
const words = { today: 'Today', yesterday: 'Yesterday' };
const trade = (id: string, iso: string, more: Partial<WalletTrade> = {}): WalletTrade => ({ id, hash: id.split(':')[0], at: at(iso), symbol: 'NVDAc', side: 'buy', usd: 20, tokens: '10000000', feeUsd: 0, ...more });

describe('days in the person’s own time zone', () => {
  const now = at('2026-12-29T10:00:00Z');
  const name = (iso: string, tz = KYIV) => dayName(at(iso), now, 'en', words, tz);
  it('splits at local midnight, not at UTC’s', () => {
    expect(name('2026-12-28T22:00:00Z')).toBe('Today'); // 00:00 in Kyiv
    expect(name('2026-12-28T21:59:59Z')).toBe('Yesterday');
    expect(name('2026-12-27T21:59:59Z')).toBe('27 December');
    expect(name('2026-12-28T22:00:00Z', 'America/New_York')).toBe('Yesterday');
    expect(timeOf(at('2026-12-28T22:00:00Z'), 'en', KYIV)).toBe('00:00');
  });
  it('"Yesterday" holds on the days the clocks change', () => {
    // Kyiv, 25 October 2026: a 25-hour day. 29 March: 23 hours.
    expect(dayName(at('2026-10-24T21:30:00Z'), at('2026-10-26T21:30:00Z'), 'en', words, KYIV)).toBe('Yesterday');
    expect(dayName(at('2026-03-28T22:30:00Z'), at('2026-03-30T06:00:00Z'), 'en', words, KYIV)).toBe('Yesterday');
    expect(dayName(at('2026-03-28T21:30:00Z'), at('2026-03-30T06:00:00Z'), 'en', words, KYIV)).toBe('28 March');
  });
  it('names the year only when it isn’t this one, in both languages', () => {
    expect(name('2025-12-26T10:00:00Z')).toBe('26 December 2025');
    expect(dayName(at('2026-12-26T10:00:00Z'), now, 'uk', words, KYIV)).toBe('26 грудня');
    expect(dayName(at('2025-12-26T10:00:00Z'), now, 'uk', words, KYIV)).toContain('26 грудня 2025');
    expect(dayName(at('2026-12-31T10:00:00Z'), at('2027-01-01T10:00:00Z'), 'en', words, KYIV)).toBe('Yesterday');
    expect(dayKey(at('2026-12-31T22:30:00Z'), KYIV)).toBe('2027-01-01');
  });
});

describe('the list', () => {
  const trades = [
    trade('0xa', '2026-12-29T08:00:00Z', { payWith: 'ETH' }),
    trade('0xb:0', '2026-12-28T12:00:00Z'),
    trade('0xb:1', '2026-12-28T12:00:00Z', { symbol: 'GOOGLc' }),
    trade('0xc', '2026-12-28T09:00:00Z', { side: 'sell', meme: true }),
    trade('0xd', '2026-12-20T09:00:00Z', { side: 'sell' }),
  ];
  const ids = (f: 'all' | 'buy' | 'sell') => tradesByDay(trades, f, KYIV).map((d) => [d.day, ...d.trades.map((x) => x.id)]);
  it('one group a day, newest first; two trades of one transaction both stay, apart', () => {
    expect(ids('all')).toEqual([['2026-12-29', '0xa'], ['2026-12-28', '0xb:0', '0xb:1', '0xc'], ['2026-12-20', '0xd']]);
    expect(tradesByDay([...trades].reverse(), 'all', KYIV).map((d) => d.day)).toEqual(['2026-12-29', '2026-12-28', '2026-12-20']);
  });
  it('Bought and Sold; a stock swapped for a meme is among the sold; a day with nothing left goes', () => {
    expect(ids('buy')).toEqual([['2026-12-29', '0xa'], ['2026-12-28', '0xb:0', '0xb:1']]);
    expect(ids('sell')).toEqual([['2026-12-28', '0xc'], ['2026-12-20', '0xd']]);
    expect(tradesByDay([], 'all', KYIV)).toEqual([]);
  });
});

describe('shares and the price of one', () => {
  const row = (symbol: string, more: Partial<TapeRow> = {}) => ({ symbol, multiplier: 1, ...more }) as TapeRow;
  it('a split stock counts shares, not tokens (SNDKc, 8 for 1)', () => {
    const s = tradeShares({ tokens: '10000000', usd: 80, at: 0 }, getStock('SNDKc'), row('SNDKc', { multiplier: 8 }), [])!;
    expect([s.shares, s.perShare].map((n) => +n.toFixed(8))).toEqual([0.8, 100]);
  });
  it('nothing, rather than a guess, without the tokens, the stock, its row or its shares per token', () => {
    const stock = getStock('NVDAc');
    expect(tradeShares({ tokens: '10000000', usd: 14, at: 0 }, stock, row('NVDAc'), [])).toEqual({ shares: 0.1, perShare: 140 });
    for (const [tokens, s, r] of [[null, stock, row('NVDAc')], ['0', stock, row('NVDAc')], ['1', undefined, row('X')], ['1', stock, undefined], ['1', stock, row('NVDAc', { multiplierRead: false })]] as const) {
      expect(tradeShares({ tokens, usd: 14, at: 0 }, s, r, [])).toBeNull();
    }
  });
  it('a dividend after a trade leaves it as it was; a split after it counts', () => {
    const raw = (n: number) => String(BigInt(Math.round(n * 1e9)) * BigInt(1e9));
    const act = (symbol: string, atMs: number, from: number | null, to: number) => ({ symbol, atMs, fromRaw: from === null ? null : raw(from), toRaw: raw(to), block: '1', tx: '0x', logIndex: 0 }) as CorporateAction;
    const of = (when: number, actions: CorporateAction[], multiplier: number, sym = 'NVDAc') => tradeShares({ tokens: '50000000', usd: 100, at: when }, getStock(sym), row(sym, { multiplier }), actions)?.shares;
    const dividend = act('NVDAc', 100, 1, 1.02);
    expect(of(50, [dividend], 1.02)).toBeCloseTo(0.5, 10); // bought before it
    expect(of(150, [dividend], 1.02)).toBeCloseTo(0.51, 10); // after it
    expect(of(50, [act('AAPLc', 100, 1, 1.02)], 1)).toBeCloseTo(0.5, 10); // another stock's
    // A dividend, a 4-for-1 split, a dividend, given in any order.
    const all = [act('NVDAc', 300, 4.08, 4.1), dividend, act('NVDAc', 200, 1.02, 4.08)];
    expect(of(50, all, 4.1)).toBeCloseTo(2, 10);
    expect(of(150, all, 4.1)).toBeCloseTo(2.04, 10);
    expect(of(350, all, 4.1)).toBeCloseTo(2.05, 10);
    expect(of(50, [act('NVDAc', 100, null, 1.02)], 1.02)).toBeUndefined(); // the value before it is not known
    // Hidden while a split is in only one of the two: not stored yet, or the prices are older than it.
    expect(of(50, [dividend], 4.08)).toBeUndefined();
    expect(of(50, all, 1.02)).toBeUndefined();
    expect(of(50, [dividend], 1.03)).toBeCloseTo(0.5, 10); // only a dividend not stored yet
    expect(of(350, all, 1.02)).toBeUndefined(); // bought after the split, prices from before it
    expect(tradeShares({ tokens: '50000000', usd: 100, at: 50 }, getStock('NVDAc'), row('NVDAc'), null)).toBeNull(); // dividends not read
  });
});
