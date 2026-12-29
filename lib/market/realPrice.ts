// The real stock's price from two sources (2026-12-29): Yahoo, which every exact gap is measured against, and Chainlink
// (lib/market/chainlink.ts), which checks it while the US market is open and stands in for it at night. Pure, for the
// server and the browser. The tape's own fields (cashLastUsd, cashPriceType, basisBp) never hold a Chainlink price: the gap
// history, the alerts, the trade plan, agent trades and the Basis Tilt weights read those, so an approximate night price
// can't make a gap there. One exception reads the feed itself: the plan's night check, which can only turn a buy into a
// wait (newerFeed, below). A screen that shows the night price takes it from nightReference and marks it "about".
import { PLAN_LIMITS } from '../agent/limits';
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
  /** What screens call the overnight price: Chainlink's, when it is newer than Yahoo's, at night and on into pre-market until
   *  Yahoo has a trade there (else a stock could turn "fair" at 4 am against the old close). Screens read it from nightReference. */
  overnight: FeedPrice | null;
}

export function realPriceFields(feed: FeedPrice | null, yahoo: { usd: number | null; asOfMs: number | null; type?: TapeRow['cashPriceType'] }, state: SessionState, now: Date): RealPriceFields {
  const ratio = feed && yahoo.usd != null && yahoo.usd > 0 ? feed.usd / yahoo.usd : null;
  const newer = feed != null && yahoo.asOfMs != null && feed.asOfMs > yahoo.asOfMs;
  return {
    chainlink: feed,
    sourcesDiffer: state === 'open' && ratio != null && Math.abs(ratio - 1) > MAX_SOURCE_DIFF,
    overnight: newer && ratio != null && ratio < SPLIT_RATIO && ratio > 1 / SPLIT_RATIO && (isNightSession(now) || (state === 'pre-market' && yahoo.type === 'regular')) ? feed : null,
  };
}

/** While the market is open a live Yahoo price is seconds old; one this old is still yesterday's close. */
const OLD_IN_SESSION_MS = 12 * 60 * 60 * 1000;
/** Before the open and after the close, Yahoo's last trade can be hours old: past this, a newer feed counts. */
const OLD_EXTENDED_MS = 30 * 60 * 1000;

/** Chainlink's price when the Yahoo price a gap is measured from is an old one and the feed has moved since: nights, weekends,
 *  holidays, before the first extended-hours trade or over 30 minutes after the last one, and just after 9:30 until Yahoo has today's first. Else null. Only to
 *  hold a buy back (nightHeld in lib/agent/plan.ts) or the words "fair" and "costs less" (stockMoved), never to show or measure a gap: a price
 *  a split away is kept, as a crash looks the same. */
export function newerFeed(row: Pick<TapeRow, 'chainlink' | 'cashStale' | 'cashPriceType' | 'cashAsOfMs' | 'closeAsOfMs'>, state: string, now = Date.now()): FeedPrice | null {
  if (!row.chainlink || row.cashStale) return null;
  const shut = state.startsWith('closed');
  const from = shut ? row.closeAsOfMs : row.cashAsOfMs;
  if (from == null || row.chainlink.asOfMs <= from) return null;
  const old = shut || (state === 'open' ? now - from > OLD_IN_SESSION_MS : row.cashPriceType === 'regular' || now - from > OLD_EXTENDED_MS);
  return old ? row.chainlink : null;
}

/** The pool is over the plan's 3% above a newer price for the real stock: the plan makes a buy wait, and Simple says why. */
export function stockMoved(row: Parameters<typeof newerFeed>[0] & Pick<TapeRow, 'onchainMidUsd'>, state: string, now?: number): boolean {
  const feed = newerFeed(row, state, now);
  return feed != null && row.onchainMidUsd != null && (row.onchainMidUsd / feed.usd - 1) * 10_000 > PLAN_LIMITS.maxAbsGapBp;
}

/** The two sources disagree now, so nothing here may be called a fair price. */
export const sourcesDiffer = (row: Pick<TapeRow, 'sourcesDiffer'>, state: string): boolean => state === 'open' && row.sourcesDiffer === true;

export interface NightReference extends FeedPrice {
  /** The token against it, in bp. About: the feed can be 0.5% behind, and is a smoothed price with few trades under it. */
  bp: number | null;
}

/** The night price to show a stock against, or null when the row's own (Yahoo) price is the reference. */
export function nightReference(row: Pick<TapeRow, 'overnight' | 'cashStale' | 'onchainMidUsd'> | null | undefined, state: string): NightReference | null {
  if (!row?.overnight || row.cashStale || !(state.startsWith('closed') || state === 'pre-market')) return null;
  const { usd, asOfMs } = row.overnight;
  return { usd, asOfMs, bp: row.onchainMidUsd != null ? (row.onchainMidUsd / usd - 1) * 10_000 : null };
}

export type ShownRow = TapeRow & { night?: boolean };

/** The row as a table shows it: at night, its real price and gap are Chainlink's and `night` says to mark them. For the
 *  screen only: never pass one on to anything that stores, alerts or trades. */
export function shownRow(row: TapeRow, state: string): ShownRow {
  const night = nightReference(row, state);
  return night ? { ...row, cashLastUsd: night.usd, cashAsOfMs: night.asOfMs, basisBp: night.bp, night: true } : row;
}
