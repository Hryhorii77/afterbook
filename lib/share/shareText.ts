// The gap a page leads with and the sentence that goes with a shared link. Pure (types only from
// lib/market/tape), so the page on screen (HomeClient), the share snapshot (lib/share/shareSnapshot.ts) and the
// card (lib/share/ogImage.tsx) compute the same number and the same words from the same tape.
import type { TapeResult, TapeRow } from '../market/tape';
import { gapVsAboutText, gapVsText } from '../format';
import { nightReference } from '../market/realPrice';
import { basketLabel, type BasketLeg } from '../build/customBasket';

type Session = TapeResult['session'];

export function shortName(row: { name: string; cashTicker: string }): string {
  const name = row.name.replace(/(?:[, ]+(?:Inc\.?|Corporation|Corp\.?|Co\.?))+$/i, '').trim();
  return name && name.length <= 22 ? `${name} (${row.cashTicker})` : row.cashTicker;
}

/** A gap's words before what it is against: "about" and no bp at night, when the price it is against is approximate. */
export const gapWords = (gap: number, about: boolean) => (about ? gapVsAboutText(gap) : gapVsText(gap));

/** Whether this row's headline gap is against Chainlink's night price (heroGapBp then is too). */
export const heroIsAbout = (row: TapeRow | null | undefined, session: Pick<Session, 'state'>): boolean => nightReference(row, session.state) != null;

/** A stock page's headline gap. At night it is against Chainlink's price when there is a newer one (heroIsAbout). Else, while the cash market is shut it is anchored to the actual close
 *  (same basis /today uses), not a live extended-hours print, so the sentence, the big number,
 *  the card and /today never disagree about the same instant. */
export function heroGapBp(row: TapeRow | null | undefined, session: Session): number | null {
  if (!row) return null;
  const night = nightReference(row, session.state);
  if (night) return night.bp;
  return session.state.startsWith('closed') && row.closeUsd != null && row.onchainMidUsd != null
    ? ((row.onchainMidUsd - row.closeUsd) / row.closeUsd) * 10_000
    : row.basisBp;
}

/** What a stock's gap is measured against, in words: "the cash price", "Friday’s close",
 *  "the cash pre-market price". Before the open and after the close the row only holds an
 *  extended-hours price when Yahoo had a real print (cashPriceType); without one, "cash" is still
 *  the last regular close, so the label must say so. */
export function heroReferenceLabel(row: TapeRow | null | undefined, tape: Pick<TapeResult, 'rows' | 'session'>): string {
  const state = tape.session.state;
  if (state === 'open') return 'the cash price';
  if (nightReference(row, state)) return 'the overnight price';
  const onExtendedPrint = row?.cashPriceType === 'pre-market' || row?.cashPriceType === 'after-hours';
  const usingClose = state.startsWith('closed') || !onExtendedPrint;
  if (!usingClose) return `the cash ${state === 'pre-market' ? 'pre-market' : 'after-hours'} price`;
  const closedAt = Math.max(0, ...tape.rows.map((r) => r.closeAsOfMs ?? 0));
  if (closedAt <= 0) return 'the cash close';
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long' }).format(new Date(closedAt));
  return `${weekday}’s close`;
}

export function stockShareText(row: TapeRow | null | undefined, tape: Pick<TapeResult, 'rows' | 'session'>): string {
  if (row?.noMarket) return `${shortName(row)} has no real market on Base yet: its pool is almost empty.`;
  const gap = heroGapBp(row, tape.session);
  return row && gap != null
    ? `On Base, ${shortName(row)} is trading ${gapWords(gap, heroIsAbout(row, tape.session))} ${heroReferenceLabel(row, tape)}.`
    : 'Cash close vs the onchain price on Aero for Coinbase tokenized stocks on Base.';
}

/** `reference` ends "the cash …": "price", "close", "after-hours price" (shownReference's word); at night, `about`, it is
 *  "the overnight price". */
export function todayShareText(symbol: string, gapBp: number, reference: string, about = false): string {
  return `On Base, ${symbol} is trading ${gapWords(gapBp, about)} the ${about ? '' : 'cash '}${reference}.`;
}

export function basketShareText(legs: BasketLeg[], gapBp: number | null, reference: string): string {
  return gapBp != null
    ? `My custom basket (${basketLabel(legs)}) is trading ${gapVsText(gapBp)} ${reference} onchain.`
    : `My custom basket of Base tokenized stocks: ${basketLabel(legs)}.`;
}
