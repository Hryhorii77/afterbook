import { describe, expect, it } from 'vitest';
import { shortfall, openProfit, positionOf, signedUsd, type WalletTrade } from '../lib/swap/profit';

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
