import type { TapeResult, TapeRow } from './tape';
import { AUTO_PICK_HOLD } from '../agent/limits';
import { splitByLiquidity } from './liquidity';
import { nightReference } from './realPrice';

export interface TodaySnapshot {
  sessionLabel: string;
  /** Cash market has been closed this long (ms), or 0 while it's open. */
  closedForMs: number;
  nextOpenIso: string;
  /** The single row worth leading with: largest |basis| among liquid names,
   *  falling back to the largest among thin ones if no liquid pool has a
   *  reading yet — never silently drops the headline stat to "—" just
   *  because the deepest pools happen to be flat right now. */
  headline: TapeRow | null;
  /** Sum of depthUsd across every liquid-tier row — a single "real, on-chain
   *  liquidity sitting behind this tape" figure, not a per-symbol one. */
  totalLiquidDepthUsd: number;
  liquidCount: number;
  thinCount: number;
}

/** What /today measures a stock's gap against right now, in the same rule as the home page's hero
 *  (heroGapBp in lib/share/shareText.ts), so the two never disagree about the same instant: the live cash
 *  price while the market is open; a live pre-market or after-hours trade when the row has one; the
 *  last regular close otherwise (overnight, weekends, or no extended-hours trade yet). */
export interface TodayReference {
  bp: number | null;
  cashUsd: number | null;
  /** Ends "the cash …": "price", "close", "after-hours price", "pre-market price". */
  word: string;
  /** The cash card's label: "Cash price", "Cash close", "Cash after-hours", "Cash pre-market"; "Overnight price". */
  cardLabel: string;
  /** Against Chainlink's night price (shownReference only): the gap is approximate and must be shown as "about". */
  about?: boolean;
}

/** What a page shows a stock's gap against: Chainlink's price at night when there is a newer one, else todayReference. For
 *  screens, cards and shared sentences only. The trade plan, agent trades and rules measure from todayReference (the night price can only make them wait, nightHeld in lib/agent/plan.ts): their limits are
 *  exact, and their past gaps are measured from the close (2026-12-29). */
export function shownReference(row: TapeRow, session: Pick<TapeResult['session'], 'state'>): TodayReference {
  const night = nightReference(row, session.state);
  return night ? { bp: night.bp, cashUsd: night.usd, word: 'overnight price', cardLabel: 'Overnight price', about: true } : todayReference(row, session);
}

export function todayReference(row: TapeRow, session: Pick<TapeResult['session'], 'state'>): TodayReference {
  if (session.state === 'open') return { bp: row.basisBp, cashUsd: row.cashLastUsd, word: 'price', cardLabel: 'Cash price' };
  const extended = !session.state.startsWith('closed') && (row.cashPriceType === 'pre-market' || row.cashPriceType === 'after-hours');
  if (extended) {
    const name = row.cashPriceType === 'pre-market' ? 'pre-market' : 'after-hours';
    return { bp: row.basisBp, cashUsd: row.cashLastUsd, word: `${name} price`, cardLabel: `Cash ${name}` };
  }
  return { bp: closeBasisBp(row), cashUsd: row.closeUsd, word: 'close', cardLabel: 'Cash close' };
}

export function closeBasisBp(row: TapeRow): number | null {
  return row.closeUsd != null && row.onchainMidUsd != null
    ? ((row.onchainMidUsd - row.closeUsd) / row.closeUsd) * 10_000
    : null;
}

function pickHeadline(rows: TapeRow[], session: Pick<TapeResult['session'], 'state'>): TapeRow | null {
  let best: TapeRow | null = null;
  let bestAbs = -1;
  for (const row of rows) {
    const b = shownReference(row, session).bp;
    if (b == null) continue;
    const abs = Math.abs(b);
    if (abs > bestAbs) {
      bestAbs = abs;
      best = row;
    }
  }
  return best;
}

export function buildTodaySnapshot(tape: Pick<TapeResult, 'rows' | 'session'>): TodaySnapshot {
  const marketOpen = tape.session.state === 'open';
  const { liquid, thin } = splitByLiquidity(tape.rows);

  // The same reference the homepage's gap-hero uses (shownReference), so a screenshot of / and a
  // screenshot of /today never disagree about the same instant.
  // New listings held out of automatic picks (AUTO_PICK_HOLD) never lead the page: a day-two IPO with moving depth
  // shouldn't be the first thing people see (owner, 2026-11-20). This also sets the home card's and the tape's
  // opening stock.
  const shown = (rows: typeof liquid) => rows.filter((r) => !AUTO_PICK_HOLD[r.symbol]);
  const headline = pickHeadline(shown(liquid), tape.session) ?? pickHeadline(shown(thin), tape.session);

  const closedForMs = marketOpen
    ? 0
    : Math.max(0, ...tape.rows.map((r) => r.closeAsOfMs ?? 0).filter((ms) => ms > 0), 0);
  // Math.max(0, ...[], 0) on an empty filtered array still yields 0 — the
  // "no close data yet" case reads as "just closed" rather than NaN/-Infinity.

  return {
    sessionLabel: tape.session.label,
    closedForMs: closedForMs > 0 ? Date.now() - closedForMs : 0,
    nextOpenIso: tape.session.nextOpenIso,
    headline,
    totalLiquidDepthUsd: liquid.reduce((sum, r) => sum + (r.depthUsd ?? 0), 0),
    liquidCount: liquid.length,
    thinCount: thin.length,
  };
}
