// What /api/v1/x402/lp-range says about earnings (2026-12-21). The range is widened only for a known date inside the
// holding window; an unknown date used to answer nextEarningsDate: null and earningsAdjustmentApplied: false alone, which
// an agent reads as "no report soon". Every case now has its own status and sentence.
export type EarningsStatus = 'announced' | 'none-found' | 'unconfirmed' | 'not-applicable';

export interface RangeEarnings {
  /** The announced date, when there is one (still given when it is unconfirmed: it still widens the range). */
  nextEarningsDate: string | null;
  /** The day of our last check; null when that check is too old to vouch for the answer. */
  earningsCheckedOn: string | null;
  earningsStatus: EarningsStatus;
  /** True when the known date falls inside the holding window, so the range was widened. */
  earningsAdjustmentApplied: boolean;
  earningsNote: string;
}

const nyDate = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

export function rangeEarnings(ticker: string, next: { date: string | null; checkedOn: string | null }, holdingDays: number, now = Date.now(), fund = false): RangeEarnings {
  if (fund) {
    return { nextEarningsDate: null, earningsCheckedOn: null, earningsStatus: 'not-applicable', earningsAdjustmentApplied: false, earningsNote: `${ticker} is an index fund, so it has no earnings report of its own. The range is not widened for one.` };
  }
  const { date, checkedOn } = next;
  // New York days on both sides, as nextEarnings counts them: a report any time on the window's last day, or later today,
  // is inside (we know the day of a report, not its hour).
  const inWindow = date != null && date >= nyDate(now) && date <= nyDate(now + holdingDays * 86_400_000);
  const window = `your ${holdingDays}-day window`;
  const status: EarningsStatus = !checkedOn ? 'unconfirmed' : date ? 'announced' : 'none-found';
  const widened = inWindow ? `It falls inside ${window}, so the range is widened.` : `It falls outside ${window}, so the range is not widened.`;
  const unknown = `The range is not widened for one, and a report may fall inside ${window}.`;
  const note =
    status === 'announced'
      ? `${ticker} announced its next earnings report for ${date} (checked ${checkedOn}). ${widened}`
      : status === 'none-found'
        ? `No announced date found for ${ticker}'s next earnings report (checked ${checkedOn}; one may have been announced since). ${unknown}`
        : date
          ? `${ticker}'s next earnings report was announced for ${date}, but our last check is too old to confirm it and companies move dates. ${widened}`
          : `Couldn't confirm ${ticker}'s next earnings date: our last check is too old. ${unknown}`;
  return { nextEarningsDate: date, earningsCheckedOn: checkedOn, earningsStatus: status, earningsAdjustmentApplied: inWindow, earningsNote: note };
}
