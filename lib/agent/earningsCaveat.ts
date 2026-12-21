// What a check says about a stock's earnings date when it can't vouch for one. Apart from plan.ts so the pages can use it
// without the server's code. The sentence lives in the leg's reasons; surfaces that show no reasons (a basket's picks, a
// rebalance run, the Telegram replies) must still say it, or "passed your earnings limit" reads as "no report soon".
import type { TapeRow } from '../market/tape';

const UNKNOWN = 'No announced date found for ';
const UNSURE = 'Couldn’t confirm ';

/** The caveat for a stock with no known date, or whose known date hasn't been re-checked in time; null when there is none.
 *  `days` is how far off the known date is. */
export function earningsCaveat(row: Pick<TapeRow, 'cashTicker' | 'nextEarningsDate' | 'earningsCheckedOn'>, days: number | null): string | null {
  const checked = row.earningsCheckedOn;
  if (!row.nextEarningsDate) {
    return checked
      ? `${UNKNOWN}${row.cashTicker}’s next earnings report (checked ${checked}; one may have been announced since).`
      : `${UNSURE}${row.cashTicker}’s earnings date: our last check is too old. Check it before buying.`;
  }
  return checked ? null : `${UNSURE}${row.cashTicker}’s earnings date: it was announced for ${row.nextEarningsDate}, ${days} days away, but our last check is too old and companies move dates. Check it before buying.`;
}

/** The caveat in a checked leg's reasons, if any. */
export function caveatIn(leg: { reasons: string[] } | undefined): string | null {
  return leg?.reasons.find((r) => r.startsWith(UNKNOWN) || (r.startsWith(UNSURE) && r.includes('’s earnings date'))) ?? null;
}

/** One line naming the stocks with a caveat, for replies too short to give each its sentence; null when none has one. */
export function caveatLine(legs: { symbol: string; reasons: string[] }[], symbols: string[]): string | null {
  const names = symbols.filter((s) => caveatIn(legs.find((l) => l.symbol === s)));
  return names.length ? `Next earnings date not known for ${names.join(', ')}: a report may be close. Check before buying.` : null;
}
