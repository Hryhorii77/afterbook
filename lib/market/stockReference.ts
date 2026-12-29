import type { StockPriceKind } from '../i18n/en';
import { nightReference } from './realPrice';
import type { TapeRow } from './tape';

/** The real stock's price the gap is measured against, what it is and when it is from (the home page and Simple). Labels
 *  come from the row's data (cashPriceType, overnight), never from the clock alone (CLAUDE.md). */
export function stockReference(row: TapeRow, state: string): { usd: number | null; kind: StockPriceKind; asOfMs: number | null } {
  if (state === 'open') return { usd: row.cashLastUsd, kind: 'live', asOfMs: row.cashAsOfMs };
  const { cashPriceType } = row;
  if (!state.startsWith('closed') && (cashPriceType === 'pre-market' || cashPriceType === 'after-hours')) return { usd: row.cashLastUsd, kind: cashPriceType, asOfMs: row.cashAsOfMs };
  const night = nightReference(row, state);
  if (night) return { usd: night.usd, kind: 'overnight', asOfMs: night.asOfMs };
  return row.closeUsd != null ? { usd: row.closeUsd, kind: 'close', asOfMs: row.closeAsOfMs } : { usd: row.cashLastUsd, kind: 'close', asOfMs: row.cashAsOfMs };
}
