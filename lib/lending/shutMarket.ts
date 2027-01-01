// Borrowing while the US market is shut (owner, 2027-01-01): a loan's health at Base's price, the extra confirmation it can
// ask for, and when a paused or stuck Chainlink feed stops a new borrow or withdrawal. Pure, for the borrow panel and its
// tests. None of it sets an amount: the limits stay on Aave's price (SAFE_HEALTH, RISKY_HEALTH).
import { feedStuck, getSessionInfo } from '../market/marketClock';
import { debtUsd, healthAtPrices, RISKY_HEALTH, withChange, type AavePosition, type AaveReserve } from './aaveBorrow';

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

/** What the extra confirmation is about: a health at Base's price under 1.25 ('low'), already under 1, where Aave would start
 *  selling the collateral ('sold'), or one that can't be worked out ('unknown'). */
export type ConfirmLevel = 'low' | 'sold' | 'unknown';

/** The extra confirmation a change needs while the market is shut. null when none is; never for repaying or adding collateral. */
export function baseConfirm(pos: AavePosition, change: LoanChange, base: BasePrices | null, now = Date.now()): { level: 'low' | 'sold'; health: number } | { level: 'unknown' } | null {
  if (!weakens(pos, change)) return null;
  const at = healthAtBase(withChange(pos, change), base, now);
  if (at.kind === 'unknown') return { level: 'unknown' };
  return at.kind === 'known' && at.health < RISKY_HEALTH ? { level: at.health < 1 ? 'sold' : 'low', health: at.health } : null;
}

/** What is known of a stock's price feed: who paused it, and when it last changed. */
export interface FeedStatus {
  pausedBy: 'Chainlink' | 'Aave' | null;
  /** Aave has frozen it: no more of it is taken as collateral, while borrowing, repaying and withdrawing go on. */
  frozen?: boolean;
  /** Only the freeze is known: another read failed, so its price can't be relied on. */
  unread?: boolean;
  updatedAtMs: number;
}

/** Why a borrow or withdrawal must wait, by the feeds of the stocks it relies on: every stock behind the loan, and the one
 *  coming out. A paused feed holds its value from before the split or dividend; one that is stuck or can't be read can't be
 *  trusted either. Old over a weekend or holiday is normal. Always null for repaying and adding collateral. With no loan no price
 *  matters: only Aave's own pause of the stock coming out counts, as Aave then refuses to pay it out. */
export function feedStop(pos: AavePosition, change: LoanChange, feeds: Map<number, FeedStatus>, now = Date.now()): { why: 'paused' | 'stuck' | 'unread'; symbol: string; by?: string } | null {
  const loan = weakens(pos, change);
  if (!loan && (change.withdrawRaw ?? ZERO) <= ZERO) return null;
  const relied = (loan ? counted(withChange(pos, { ...change, withdrawRaw: ZERO })) : []).map((c) => c.reserve);
  const out = pos.collateral.find((c) => c.reserve.reserveId === change.reserveId)?.reserve;
  if ((change.withdrawRaw ?? ZERO) > ZERO && out && !relied.includes(out)) relied.push(out);
  // Aave's own pause is told first: it is the one that changes what can still be added.
  for (const by of loan ? (['Aave', 'Chainlink'] as const) : (['Aave'] as const)) {
    const r = relied.find((x) => feeds.get(x.reserveId)?.pausedBy === by);
    if (r) return { why: 'paused', symbol: r.symbol, by };
  }
  if (!loan) return null;
  for (const r of relied) {
    const f = feeds.get(r.reserveId);
    if (!f || f.unread) return { why: 'unread', symbol: r.symbol };
    if (feedStuck(f.updatedAtMs, new Date(now))) return { why: 'stuck', symbol: r.symbol };
  }
  return null;
}

/** Aave itself has paused or frozen the stock, so it refuses more of it as collateral: the one case where adding can't be offered. Only one
 *  that was read counts: an unread one never stops adding collateral. */
export const addRefused = (reserveId: number, feeds: Map<number, FeedStatus>): boolean => feeds.get(reserveId)?.pausedBy === 'Aave' || feeds.get(reserveId)?.frozen === true;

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

export const addRefusedText = (symbol: string) => `Aave takes no more ${symbol} as collateral right now: it has paused or frozen it. You can still repay, or add another stock as collateral.`;

/** Health rounded down, for one that is under a line: 0.996 must not read "1.00, under 1". */
export const healthDown = (hf: number) => (Math.floor(hf * 100) / 100).toFixed(2);

/** The last word before the wallet is asked, on reads made just then: why this change can't be sent, or null. `ticked` is what the
 *  person confirmed on screen; a read that failed (null, or a feed missing from the map) is never taken for a good one. `now` is Base's own time, from the
 *  same read as the feeds (null when it couldn't be read): a device's clock can be wrong, and would hide the warning. */
export function signRefusal(pos: AavePosition, change: LoanChange, fresh: { feeds: Map<number, FeedStatus>; base: BasePrices | null }, ticked: ConfirmLevel | null, now: number | null): string | null {
  if (now == null) return weakens(pos, change) ? "Base couldn't be read just now. Try again in a moment." : null;
  const stop = feedStop(pos, change, fresh.feeds, now);
  if (stop) return feedStopText(stop);
  const added = pos.collateral.find((c) => c.reserve.reserveId === change.reserveId)?.reserve;
  if (added && (change.addRaw ?? ZERO) > ZERO && addRefused(added.reserveId, fresh.feeds)) return addRefusedText(added.symbol);
  const c = baseConfirm(pos, change, fresh.base, now);
  // Someone who accepted that the collateral could be sold straight away has accepted less than that too.
  if (!c || ticked === c.level || (c.level === 'low' && ticked === 'sold')) return null;
  return `${c.level === 'unknown' ? NO_BASE_PRICE : `At Base's price your loan's health would now be ${healthDown(c.health)}`}. Read the note above the button, tick its box and try again.`;
}

/** The tape's answer as Base's prices, or null for one that isn't (an error, or carried over from an earlier read). */
export function basePricesOf(ok: boolean, tape: { rows?: { symbol: string; tokenUsd?: number | null }[]; fetchedAt?: number; error?: string } | null): BasePrices | null {
  if (!ok || !tape || tape.error || !Array.isArray(tape.rows) || typeof tape.fetchedAt !== 'number') return null;
  return { prices: new Map(tape.rows.flatMap((r) => (r.tokenUsd != null && r.tokenUsd > 0 ? [[r.symbol, r.tokenUsd] as const] : []))), fetchedAt: tape.fetchedAt };
}

export const FEED_READS = 4;
/** Each stock's four reads, in order: the registry's (multiplier, paused), Aave's reserve config, Aave's feed for it, and that
 *  feed's latest round. A stock is missing when one failed, its feed isn't the page's any more, or its price isn't one. */
export function feedStatuses(stocks: AaveReserve[], read: readonly { status: string; result?: unknown }[] | undefined): Map<number, FeedStatus> {
  const feeds = new Map<number, FeedStatus>();
  stocks.forEach((s, i) => {
    const [params, reserve, source, round] = (read ?? []).slice(i * FEED_READS, (i + 1) * FEED_READS).map((r) => (r.status === 'success' ? r.result : null));
    // Aave's first: with both paused it also refuses more of the stock, and the panel must not suggest adding it.
    const pausedBy = (reserve as { paused: boolean } | null)?.paused ? 'Aave' : (params as [bigint, boolean] | null)?.[1] ? 'Chainlink' : null;
    const frozen = (reserve as { frozen?: boolean } | null)?.frozen ? { frozen: true } : {};
    const same = typeof source === 'string' && s.feed != null && source.toLowerCase() === s.feed.toLowerCase();
    const [, answer, , updatedAt] = (round as readonly bigint[] | null) ?? [ZERO, ZERO, ZERO, ZERO];
    // Either pause is enough by itself; "not paused" needs every read.
    if (pausedBy) feeds.set(s.reserveId, { pausedBy, updatedAtMs: 0, ...frozen });
    else if (params && reserve && same && answer > ZERO && updatedAt > ZERO) feeds.set(s.reserveId, { pausedBy, updatedAtMs: Number(updatedAt) * 1000, ...frozen });
    // A freeze that was read is told whatever else failed: it is what stops a wasted approval.
    else if ('frozen' in frozen) feeds.set(s.reserveId, { pausedBy: null, updatedAtMs: 0, frozen: true, unread: true });
  });
  return feeds;
}
