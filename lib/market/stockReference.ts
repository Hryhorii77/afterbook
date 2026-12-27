import type { StockPriceKind } from '../i18n/en';
import type { TapeRow } from './tape';

/** The real stock's price the gap is measured against, and what it is (the home page and Simple). Labels come from the
 *  row's data (cashPriceType), never from the clock alone (CLAUDE.md). */
export function stockReference(row: TapeRow, state: string): { usd: number | null; kind: StockPriceKind } {
  if (state === 'open') return { usd: row.cashLastUsd, kind: 'live' };
  const { cashPriceType } = row;
  if (!state.startsWith('closed') && (cashPriceType === 'pre-market' || cashPriceType === 'after-hours')) return { usd: row.cashLastUsd, kind: cashPriceType };
  return { usd: row.closeUsd ?? row.cashLastUsd, kind: 'close' };
}
