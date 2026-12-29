import { describe, expect, it } from 'vitest';
import { openProfit, positionOf, resultClass, resultText, saleResults, shortfall, signedPct, signedUsd, type WalletTrade } from '../lib/swap/profit';

// 2026-12-28: Simple's Home. One token is 10^8 raw units here.
const ONE = 100_000_000;
let at = 0;
const t = (side: 'buy' | 'sell', usd: number, tokens: number | null, when = ++at): WalletTrade => ({ id: '0x', feeUsd: 0, hash: '0x', at: when, symbol: 'NVDAc', side, usd, tokens: tokens === null ? null : String(Math.round(tokens * ONE)) });
const open = (trades: WalletTrade[], held: number, price: number) => openProfit(positionOf(trades)!, BigInt(Math.round(held * ONE)), price, 8);

describe('profit or loss on what was bought here', () => {
  it('two buys: the average price paid', () => {
    const p = positionOf([t('buy', 100, 1), t('buy', 200, 1)])!;
    expect([p.costUsd, p.realizedUsd, p.tokens]).toEqual([300, 0, BigInt(2 * ONE)]);
    expect(open([t('buy', 100, 1), t('buy', 200, 1)], 2, 160)).toBeCloseTo(20);
  });
  it('a part sold keeps its share of the cost, and its own result stays', () => {
    const trades = [t('buy', 300, 2), t('sell', 180, 1)];
    const p = positionOf(trades)!;
    expect([p.costUsd, p.realizedUsd]).toEqual([150, 30]);
    expect(open(trades, 1, 140)).toBeCloseTo(-10);
  });
  it('all sold, then bought again: starts from the new price', () => {
    const p = positionOf([t('buy', 100, 1), t('sell', 90, 1), t('buy', 50, 1)])!;
    expect([p.costUsd, p.realizedUsd]).toEqual([50, -10]);
  });
  it('the order the log gives them in does not matter, nor a buy and a sale in one block', () => {
    expect(positionOf([t('sell', 120, 1, 9), t('buy', 100, 1, 9)])!.realizedUsd).toBeCloseTo(20);
  });
  it('tokens from elsewhere are left out, both held and sold', () => {
    expect(open([t('buy', 100, 1)], 5, 110)).toBeCloseTo(10);
    expect(positionOf([t('buy', 100, 1), t('sell', 440, 4)])!.realizedUsd).toBeCloseTo(10);
    expect(positionOf([t('sell', 440, 4)])).toEqual({ tokens: BigInt(0), costUsd: 0, realizedUsd: 0 });
  });
  it('tokens sent away leave with their cost: not a loss', () => {
    expect(open([t('buy', 100, 1)], 0.25, 100)).toBeCloseTo(0);
    expect(open([t('buy', 100, 1)], 0, 100)).toBeNull();
  });
  it('a trade whose tokens are unknown: no number rather than a wrong one', () => {
    expect(positionOf([t('buy', 100, 1), t('buy', 100, null)])).toBeNull();
    expect(positionOf([t('buy', 100, 0)])).toBeNull();
  });
  it('signed dollars, never "+$0.00"', () => {
    expect([1.2, -0.35, 0.004, -0.004, 0, 1234.5].map(signedUsd)).toEqual(['+$1.20', '−$0.35', '$0.00', '$0.00', '$0.00', '+$1,234.50']);
  });
});

describe('each sale against the average price paid', () => {
  const withIds = (trades: WalletTrade[]) => trades.map((x, i) => ({ ...x, id: `t${i}` }));
  const sum = (trades: WalletTrade[]) => [...saleResults(trades).values()].reduce((s, r) => s + r.gainUsd, 0);
  it('all sales together are what Home counts as already made', () => {
    const trades = withIds([t('buy', 100, 1), t('sell', 60, 0.5), t('buy', 200, 1), t('sell', 90, 0.7), t('sell', 95, 0.8), t('buy', 50, 1), t('sell', 41, 1)]);
    expect(saleResults(trades).size).toBe(4);
    expect(sum(trades)).toBeCloseTo(positionOf(trades)!.realizedUsd, 10);
    // and with thousands of made-up trades
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let run = 0; run < 200; run++) {
      const list: WalletTrade[] = [];
      let have = 0;
      for (let i = 0; i < 30; i++) {
        const sell = have > 0 && rnd() < 0.5;
        const n = sell ? Math.min(have, Math.max(1, Math.floor(have * rnd() * 1.3))) : 1 + Math.floor(rnd() * 1e8);
        have += sell ? -n : n;
        list.push(t(sell ? 'sell' : 'buy', 0.01 + rnd() * 500, n / ONE));
      }
      const made = withIds(list);
      expect(saleResults(made).size).toBe(made.filter((x) => x.side === 'sell').length);
      expect(sum(made)).toBeCloseTo(positionOf(made)!.realizedUsd, 6);
    }
  });
  it('against the average, not the last buy', () => {
    const r = saleResults(withIds([t('buy', 100, 1), t('buy', 200, 1), t('sell', 165, 1)])).get('t2')!;
    expect([r.costUsd, r.gainUsd]).toEqual([150, 15]);
    expect(r.gainPct).toBeCloseTo(10);
  });
  it('no result when it can’t be known', () => {
    expect(saleResults(withIds([t('buy', 100, 1), t('sell', 440, 4)])).size).toBe(0); // part from elsewhere
    expect(saleResults(withIds([t('sell', 440, 4)])).size).toBe(0);
    expect(saleResults(withIds([t('buy', 100, 1), t('buy', 1, null), t('sell', 50, 0.5)])).size).toBe(0);
    const meme = withIds([t('buy', 100, 2), { ...t('sell', 60, 1), meme: true as const }, t('sell', 55, 1)]);
    expect([...saleResults(meme).keys()]).toEqual(['t2']);
    expect(saleResults(meme).get('t2')!.gainUsd).toBeCloseTo(5);
  });
  it('in words', () => {
    const r = (gainUsd: number, gainPct: number) => ({ costUsd: 1, gainUsd, gainPct });
    expect(resultText(r(0.12, 3.14))).toBe('+$0.12 (+3.1%)');
    expect(resultText(r(-0.05, -1.21))).toBe('−$0.05 (−1.2%)');
    expect(resultText(r(-0.0006, -0.15))).toBe(signedPct(-0.15));
    expect(resultText(r(0.12, 3.14), true)).toBe('+3.1%');
    expect(resultText(r(0.3, 0.03))).toBe('+$0.30 (0.0%)');
    expect([3, -3, 0.04, -0.04].map((p) => resultClass(r(1, p)))).toEqual(['basis-pos', 'basis-neg', undefined, undefined]);
  });
});

describe('shortfall: a sale the log may not have yet', () => {
  const held = (tokens: number) => new Map([['NVDAc', BigInt(Math.round(tokens * ONE))]]);
  const symbol = t('buy', 1, 1).symbol;
  const has = (tokens: number) => new Map([[symbol, held(tokens).get('NVDAc')!]]);
  it('only when the wallet has less than its trades leave it', () => {
    expect(shortfall([t('buy', 1, 1)], has(0))).toBe('NVDAc:100000000');
    expect(shortfall([t('buy', 1, 1)], has(1))).toBe('');
    expect(shortfall([t('buy', 1, 1)], has(3))).toBe(''); // more, bought elsewhere
    expect(shortfall([t('buy', 1, 1), t('sell', 1, 1)], has(0))).toBe('');
  });
  it('a balance that isn’t read says nothing', () => expect(shortfall([t('buy', 1, 1)], new Map())).toBe(''));
});
