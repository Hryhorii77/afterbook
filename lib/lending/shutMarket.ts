// Borrowing while the US market is shut (owner, 2027-01-01): a loan's health at Base's price, the extra confirmation it can
// ask for, and when a paused or stuck Chainlink feed stops a new borrow or withdrawal. Pure, for the borrow panel and its
// tests. None of it sets an amount: the limits stay on Aave's price (SAFE_HEALTH, RISKY_HEALTH).
import { feedStuck, getSessionInfo } from '../market/marketClock';
import { debtUsd, healthAtPrices, RISKY_HEALTH, withChange, type AavePosition } from './aaveBorrow';

/** Base's price per token by symbol, from the tape, and when the tape was built. */
export interface BasePrices {
  prices: Map<string, number>;
  fetchedAt: number;
}
/** Older than this and it isn't called Base's price now. */
export const BASE_PRICE_MAX_AGE_MS = 90_000;
export const NO_BASE_PRICE = "Base's price can't be checked right now";

export type BaseHealth = { kind: 'hidden' } | { kind: 'unknown' } | { kind: 'known'; health: number };

/** The health `pos` would have if Aave's prices moved to Base's. Hidden while the real stocks trade (pre-market and
 *  after-hours included) and without a debt; unknown when the tape is missing or old, or a counted stock has no price. */
export function healthAtBase(pos: AavePosition, base: BasePrices | null, now = Date.now()): BaseHealth {
  if (debtUsd(pos) <= 0 || !getSessionInfo(new Date(now)).state.startsWith('closed')) return { kind: 'hidden' };
  // Either way: a device clock far off can't tell how old the tape is.
  if (!base || Math.abs(now - base.fetchedAt) > BASE_PRICE_MAX_AGE_MS) return { kind: 'unknown' };
  const health = healthAtPrices(pos, (r) => base.prices.get(r.symbol) ?? null);
  return health == null ? { kind: 'unknown' } : { kind: 'known', health };
}

/** What is being signed: a borrow, a withdrawal, or something that only makes the loan safer (repaying, adding collateral). */
export interface LoanChange {
  reserveId: number;
  addRaw?: bigint;
  borrowRaw?: bigint;
  withdrawRaw?: bigint;
  repayRaw?: bigint;
}
const ZERO = BigInt(0);
const counted = (pos: AavePosition) => pos.collateral.filter((c) => c.enabled && c.suppliedRaw > ZERO);
/** A borrow, or taking out collateral that counts towards an open loan. */
function weakens(pos: AavePosition, change: LoanChange): boolean {
  if ((change.borrowRaw ?? ZERO) > ZERO) return true;
  return (change.withdrawRaw ?? ZERO) > ZERO && pos.debtRaw > ZERO && counted(pos).some((c) => c.reserve.reserveId === change.reserveId);
}

/** The extra confirmation a change needs: its health at Base's price is under 1.25 ('low'), or already under 1, where Aave
 *  would start selling the collateral ('sold'). null when none is needed; never for repaying or adding collateral. */
export function baseConfirm(pos: AavePosition, change: LoanChange, base: BasePrices | null, now = Date.now()): { level: 'low' | 'sold'; health: number } | null {
  if (!weakens(pos, change)) return null;
  const at = healthAtBase(withChange(pos, change), base, now);
  return at.kind === 'known' && at.health < RISKY_HEALTH ? { level: at.health < 1 ? 'sold' : 'low', health: at.health } : null;
}

/** What is known of a stock's price feed: who paused it, and when it last changed. */
export interface FeedStatus {
  pausedBy: 'Chainlink' | 'Aave' | null;
  updatedAtMs: number;
}

/** Why a borrow or withdrawal must wait, by the feeds of the stocks it relies on: every stock behind the loan, and the one
 *  coming out. A paused feed holds its value from before the split or dividend; one that is stuck or can't be read can't be
 *  trusted either. Old over a weekend or holiday is normal. Always null for repaying and adding collateral, which Aave also
 *  doesn't price. With no loan only the pause of the stock coming out counts. */
export function feedStop(pos: AavePosition, change: LoanChange, feeds: Map<number, FeedStatus>, now = Date.now()): { why: 'paused' | 'stuck' | 'unread'; symbol: string; by?: string } | null {
  const loan = weakens(pos, change);
  if (!loan && (change.withdrawRaw ?? ZERO) <= ZERO) return null;
  const relied = (loan ? counted(withChange(pos, { ...change, withdrawRaw: ZERO })) : []).map((c) => c.reserve);
  const out = pos.collateral.find((c) => c.reserve.reserveId === change.reserveId)?.reserve;
  if ((change.withdrawRaw ?? ZERO) > ZERO && out && !relied.includes(out)) relied.push(out);
  // Aave's own pause is told first: it is the one that changes what can still be added.
  for (const by of ['Aave', 'Chainlink'] as const) {
    const r = relied.find((x) => feeds.get(x.reserveId)?.pausedBy === by);
    if (r) return { why: 'paused', symbol: r.symbol, by };
  }
  if (!loan) return null;
  for (const r of relied) {
    const f = feeds.get(r.reserveId);
    if (!f) return { why: 'unread', symbol: r.symbol };
    if (feedStuck(f.updatedAtMs, new Date(now))) return { why: 'stuck', symbol: r.symbol };
  }
  return null;
}

/** Aave itself has paused the stock, so it refuses more of it as collateral: the one case where adding can't be offered. Only a
 *  pause that was read counts: an unread one never stops adding collateral. */
export const addRefused = (reserveId: number, feeds: Map<number, FeedStatus>): boolean => feeds.get(reserveId)?.pausedBy === 'Aave';

/** What the wallet holds that Aave takes now, for the rescue planner. */
export const addable = (balances: Map<number, bigint>, feeds: Map<number, FeedStatus>): Map<number, bigint> => new Map([...balances].filter(([id]) => !addRefused(id, feeds)));

export function feedStopText(stop: NonNullable<ReturnType<typeof feedStop>>): string {
  // Aave's own pause also refuses more of that stock, so adding it would only cost the network fee.
  if (stop.by === 'Aave') return `Aave has paused ${stop.symbol}. Borrowing and withdrawing wait until it is back; you can still repay, or add another stock as collateral.`;
  const why =
    stop.why === 'paused'
      ? `The price feed for ${stop.symbol} is paused, as it is while a split or dividend is applied`
      : stop.why === 'stuck'
        ? `Aave's price for ${stop.symbol} has not updated for more than a trading day`
        : `Aave's price feed for ${stop.symbol} couldn't be checked`;
  return `${why}. Borrowing and withdrawing wait until it is back; you can still repay and add collateral.`;
}
