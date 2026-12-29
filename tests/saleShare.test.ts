// A shared sale (2026-12-30): its numbers come from the swap log, and nothing kept or answered leads to the wallet.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WalletTrade } from '../lib/swap/profit';

const fx = vi.hoisted(() => ({ store: new Map<string, unknown>(), ttl: 0, log: null as { trades: unknown[]; complete: boolean } | null }));
vi.mock('server-only', () => ({}));
vi.mock('../lib/server/redis', () => ({ redis: { set: async (k: string, v: unknown, o: { ex: number }) => (fx.store.set(k, JSON.parse(JSON.stringify(v))), (fx.ttl = o.ex), 'OK'), get: async (k: string) => fx.store.get(k) ?? null } }));
vi.mock('../lib/swap/swapLog', () => ({ walletTrades: async () => fx.log }));

import { cleanCardSpec, createSaleShare, getShareSnapshot } from '../lib/share/shareSnapshot';

const W = '0xF668e21993f0ACd7ab00BB1cFbAeD0df28A3C8EC';
const id = (c: string) => `0x${c.repeat(64)}`;
const t = (c: string, side: 'buy' | 'sell', usd: number, tokens: string | null, at: number, over: Partial<WalletTrade> = {}): WalletTrade => ({ id: id(c), hash: id(c), at, symbol: 'NVDAc', side, usd, tokens, feeUsd: 0, ...over });
const ask = (trade: string, over: object = {}) => createSaleShare({ page: 'sale', address: W, trade, dollars: false, ...over });

beforeEach(() => {
  fx.store.clear();
  fx.log = { complete: true, trades: [t('1', 'buy', 4, '200', 1), t('2', 'sell', 2.12, '100', 2), t('3', 'buy', 1, '100', 3, { symbol: 'AAPLc' })] };
});

describe('sharing a sale', () => {
  it('keeps the stock and the percent, and nothing that leads to the person', async () => {
    const made = (await ask(id('2')))!;
    expect(made.gainPct).toBeCloseTo(6);
    expect(made).not.toHaveProperty('gainUsd');
    const kept = await getShareSnapshot(made.id);
    expect(kept).toEqual({ card: { page: 'sale', sym: 'NVDAc' }, takenAt: expect.any(Number), sale: { gainPct: made.gainPct } });
    expect(JSON.stringify([...fx.store, made]).toLowerCase()).not.toMatch(new RegExp(`${W.slice(2).toLowerCase()}|2222|2\\.12`));
    expect(fx.ttl).toBe(30 * 86_400);
  });
  it('dollars only when turned on, and not under half a cent', async () => {
    expect((await ask(id('2'), { dollars: true }))!.gainUsd).toBeCloseTo(0.12);
    expect(await ask(id('2'), { dollars: 'yes' })).not.toHaveProperty('gainUsd');
    fx.log!.trades = [t('1', 'buy', 0.4, '100', 1), t('2', 'sell', 0.3994, '100', 2)];
    expect(await ask(id('2'), { dollars: true })).not.toHaveProperty('gainUsd');
  });
  it('numbers sent by the browser are ignored', async () => {
    expect((await ask(id('2'), { gainPct: 900, sale: { gainPct: 900 }, sym: 'AAPLc' }))!.gainPct).toBeCloseTo(6);
  });
  it('nothing is made when the result isn’t known', async () => {
    for (const bad of [id('1'), id('9'), '', null]) expect(await ask(bad as string)).toBeNull(); // a buy, not this wallet's, none
    expect(await ask(id('2'), { address: 'nobody' })).toBeNull();
    fx.log!.complete = false;
    expect(await ask(id('2'))).toBeNull();
    fx.log = { complete: true, trades: [t('2', 'sell', 2.12, '100', 2)] }; // shares from elsewhere
    expect(await ask(id('2'))).toBeNull();
    fx.log = null;
    expect(await ask(id('2'))).toBeNull();
    expect(await createSaleShare(null)).toBeNull();
    expect(fx.store.size).toBe(0);
  });
  it('the other cards never take a sale', () => expect(cleanCardSpec({ page: 'sale', sym: 'NVDAc' })).toBeNull());
});
