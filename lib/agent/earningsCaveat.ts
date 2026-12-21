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
  // Rows built before New York's midnight, read after it: the date has just passed, so it says nothing about the next one.
  if (days != null && days < 0) return `${UNSURE}${row.cashTicker}’s earnings date: the last one we had (${row.nextEarningsDate}) has passed. Check it before buying.`;
  return checked ? null : `${UNSURE}${row.cashTicker}’s earnings date: it was announced for ${row.nextEarningsDate}, ${days} days away, but our last check is too old and companies move dates. Check it before buying.`;
}

/** The caveat in a checked leg's reasons, if any. */
export function caveatIn(leg: { reasons: string[] } | undefined): string | null {
  return leg?.reasons.find((r) => r.startsWith(UNKNOWN) || (r.startsWith(UNSURE) && r.includes('’s earnings date'))) ?? null;
}

/** One line for replies too short to give each stock its sentence; null when none has a caveat. Each case keeps its own
 *  words: nothing found (with the day of the check), or a date we have but couldn't confirm. */
export function caveatLine(legs: { symbol: string; reasons: string[] }[], symbols: string[]): string | null {
  const groups = new Map<string, string[]>();
  for (const sym of symbols) {
    const c = caveatIn(legs.find((l) => l.symbol === sym));
    if (!c) continue;
    const checked = c.match(/\(checked (\d{4}-\d\d-\d\d)/)?.[1];
    const announced = c.match(/announced for (\d{4}-\d\d-\d\d)/)?.[1];
    const passed = c.match(/the last one we had \((\d{4}-\d\d-\d\d)\)/)?.[1];
    const key = passed ? `passed|${passed}` : checked ? `none|${checked}` : `unsure|${announced ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), sym]);
  }
  if (!groups.size) return null;
  const parts = [...groups].map(([key, syms]) => {
    const [kind, day] = key.split('|');
    const names = syms.join(', ');
    if (kind === 'none') return `No announced earnings date found for ${names} (checked ${day}).`;
    if (kind === 'passed') return `Couldn’t confirm the next earnings date for ${names} (the last one we had, ${day}, has passed).`;
    return `Couldn’t confirm the earnings date for ${names} (${day ? `announced for ${day}, but ` : ''}our last check is too old).`;
  });
  return `${parts.join(' ')} A report may be close: check before buying.`;
}
