import type { TapeRow } from '../market/tape';
import { isThinPool } from '../market/liquidity';
import { AUTO_PICK_HOLD } from '../agent/limits';
import type { CbStock } from './tokens';

// What the Simple version (lib/mode.ts) lists, and the names people use for it. Pure.

/** Simple shows only the deepest stocks (the plan: 10 to 12, not all of them). Pro has the full list. */
export const SIMPLE_STOCKS = 12;

/** The deepest pools first, without thin or empty ones and without stocks held out of automatic picks (AUTO_PICK_HOLD). */
export const simpleStocks = (rows: TapeRow[]): TapeRow[] =>
  rows
    .filter((r) => r.onchainMidUsd != null && !r.noMarket && !isThinPool(r) && !AUTO_PICK_HOLD[r.symbol])
    .sort((a, b) => (b.depthUsd ?? 0) - (a.depthUsd ?? 0))
    .slice(0, SIMPLE_STOCKS);

/** Everyday names where the registered one isn't what people say. */
const NAMES: Record<string, string> = {
  GOOGLc: 'Google',
  AMZNc: 'Amazon',
  METAc: 'Meta',
  SPCXc: 'SpaceX',
  PLTRc: 'Palantir',
  MUc: 'Micron',
  MRVLc: 'Marvell',
  AMDc: 'AMD',
  HIMSc: 'Hims & Hers',
  LLYc: 'Eli Lilly',
  SONYc: 'Sony',
  SANc: 'Santander',
  BUDc: 'AB InBev',
  IVVc: 'S&P 500 ETF',
  IQQc: 'Nasdaq 100 ETF',
};

/** "NVIDIA", "Google": the company's everyday name. */
export const simpleName = (stock: Pick<CbStock, 'symbol' | 'name'>): string =>
  NAMES[stock.symbol] ?? stock.name.replace(/(?:[, ]+(?:Incorporated|Inc\.?|Corporation|Corp\.?|Co\.?|Limited|Ltd\.?|PLC|N\.V\.|S\.A\.|SE|Oyj|A\/S|PBC|Holdings|Group))+$/i, '').trim();
