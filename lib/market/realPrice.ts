// The real stock's price from two sources (2026-12-29): Yahoo, which every exact gap is measured against, and Chainlink
// (lib/market/chainlink.ts), which checks it while the US market is open and stands in for it at night. Pure, for the
// server and the browser. The tape's own fields (cashLastUsd, cashPriceType, basisBp) never hold a Chainlink price: the gap
// history, the alerts, the trade plan, agent trades and the Basis Tilt weights read those, so an approximate night price
// can't make a gap there. One exception reads `overnight` itself: the plan's night check, which can only turn a buy into a
// wait (nightHeld in lib/agent/plan.ts). A screen that shows the night price takes it from nightReference and marks it "about".
import { isNightSession, type SessionState } from './marketClock';
import type { FeedPrice } from './chainlink';
import type { TapeRow } from './tape';

/** Further apart than this and one of the two is wrong, or the stock is moving too fast to compare. Over a month of
 *  5-minute prices in regular hours (11 stocks, 17,151 readings to 2026-12-29) the two were more than 1% apart 0.07% of
 *  the time and more than 0.5% apart 2.8% of it: the feed's own 0.5% step is most of the difference. */
export const MAX_SOURCE_DIFF = 0.01;

/** The night price must be within a split's reach of the close (3-for-2 is the smallest common one): past it, one of them
 *  is not per the same share. The same ratio as the gap alerts'. */
export const SPLIT_RATIO = 1.4;

export interface RealPriceFields {
  /** Chainlink's price for the same share; null without a feed, while it is paused, or when it couldn't be read. */
  chainlink: FeedPrice | null;
  /** While the US market is open: Yahoo and Chainlink are more than 1% apart. */
  sourcesDiffer: boolean;
  /** At night: Chainlink's price, when it is newer than Yahoo's. As read: screens take it from nightReference, which drops one
   *  that may be a split; the plan's night check (nightHeld in lib/agent/plan.ts) doesn't, as a crash looks the same. */
  overnight: FeedPrice | null;
}

export function realPriceFields(feed: FeedPrice | null, yahoo: { usd: number | null; asOfMs: number | null }, state: SessionState, now: Date): RealPriceFields {
  const ratio = feed && yahoo.usd != null && yahoo.usd > 0 ? feed.usd / yahoo.usd : null;
  const newer = feed != null && yahoo.asOfMs != null && feed.asOfMs > yahoo.asOfMs;
  return {
    chainlink: feed,
    sourcesDiffer: state === 'open' && ratio != null && Math.abs(ratio - 1) > MAX_SOURCE_DIFF,
    overnight: newer && ratio != null && isNightSession(now) ? feed : null,
  };
}

/** The two sources disagree now, so nothing here may be called a fair price. */
export const sourcesDiffer = (row: Pick<TapeRow, 'sourcesDiffer'>, state: string): boolean => state === 'open' && row.sourcesDiffer === true;

export interface NightReference extends FeedPrice {
  /** The token against it, in bp. About: the feed can be 0.5% behind, and is a smoothed price with few trades under it. */
  bp: number | null;
}

/** The night price to show a stock against, or null when the row's own (Yahoo) price is the reference. */
export function nightReference(row: Pick<TapeRow, 'overnight' | 'cashStale' | 'onchainMidUsd' | 'cashLastUsd'> | null | undefined, state: string): NightReference | null {
  if (!row?.overnight || row.cashStale || !state.startsWith('closed')) return null;
  const { usd, asOfMs } = row.overnight;
  const ratio = usd / (row.cashLastUsd ?? NaN);
  if (!(ratio < SPLIT_RATIO && ratio > 1 / SPLIT_RATIO)) return null;
  return { usd, asOfMs, bp: row.onchainMidUsd != null ? (row.onchainMidUsd / usd - 1) * 10_000 : null };
}

export type ShownRow = TapeRow & { night?: boolean };

/** The row as a table shows it: at night, its real price and gap are Chainlink's and `night` says to mark them. For the
 *  screen only: never pass one on to anything that stores, alerts or trades. */
export function shownRow(row: TapeRow, state: string): ShownRow {
  const night = nightReference(row, state);
  return night ? { ...row, cashLastUsd: night.usd, cashAsOfMs: night.asOfMs, basisBp: night.bp, night: true } : row;
}
