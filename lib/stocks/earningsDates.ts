// When each tracked company reports next, kept by hand from the companies' own announcements (owner, 2026-12-21).
// It replaced a daily scan of Nasdaq's website calendar, which stopped answering and had no licence for this use.
//
// To refresh (the daily earnings-sync cron sends a Telegram reminder when it is due): for each stock look at the company's
// investor page, filing or press release, never a third-party calendar's estimate, then set
//   next     the announced date, or null when none was found
//   last     the date of its latest report, once you have seen it happened (feeds lib/stocks/earningsHistory.ts)
//   source   where `next` was read (or where we looked); `via` says so when that page only quotes the company
//   checked  the day you looked: only move it for a stock you really checked
// `next: null` means "no announced date found", never "no report soon".
import { STOCKS } from './tokens';

export interface EarningsEntry {
  next: string | null;
  last?: string;
  source: string;
  via?: 'secondhand';
  checked: string;
}

const D = '2026-12-21';

export const EARNINGS_DATES: Record<string, EarningsEntry> = {
  // Announced.
  INFYc: { next: '2027-01-13', source: 'https://upstox.com/news/market-news/stocks/infosys-q3-fy-27-results-schedule-check-date-time-share-price-trend-and-past-performance/article-205080/', via: 'secondhand', checked: D },
  NFLXc: { next: '2027-01-21', last: '2026-10-20', source: 'https://ir.netflix.net/investor-news-and-events/investor-events/default.aspx', checked: D },
  NOKc: { next: '2027-01-28', source: 'https://www.sec.gov/Archives/edgar/data/924613/000110465926132970/tm2630981d1_6k.htm', checked: D },
  SAPc: { next: '2027-01-28', source: 'https://www.sap.com/investors/en/financial-documents-and-events/events.html', checked: D },
  SANc: { next: '2027-02-03', source: 'https://www.santander.com/en/press-room/features/results-santander', checked: D },
  NVOc: { next: '2027-02-03', last: '2026-11-04', source: 'https://www.novonordisk.com/investors/financial-calendar.html', checked: D },
  SONYc: { next: '2027-02-04', source: 'https://www.sony.com/en/SonyInfo/IR/news/IR_Schedule2026_E.pdf', checked: D },
  ULc: { next: '2027-02-11', source: 'https://www.unilever.com/investors/results-events/upcoming-results/', checked: D },
  BUDc: { next: '2027-02-18', last: '2026-10-29', source: 'https://www.ab-inbev.com/investors/events-center', checked: D },
  VALEc: { next: '2027-02-18', last: '2026-10-29', source: 'https://kalkine.com/news/announcements/vale-releases-2027-corporate-events-calendar', via: 'secondhand', checked: D },

  // No announced date found: the company's own events page or feed lists none.
  NVDAc: { next: null, last: '2026-11-17', source: 'https://investor.nvidia.com/events-and-presentations/events-and-presentations/default.aspx', checked: D },
  AAPLc: { next: null, last: '2026-11-02', source: 'https://investor.apple.com/investor-relations/default.aspx', checked: D },
  METAc: { next: null, source: 'https://investor.atmeta.com/investor-events?section=upcomingevents', checked: D },
  GOOGLc: { next: null, last: '2026-10-28', source: 'https://abc.xyz/investor/events/default.aspx', checked: D },
  AMZNc: { next: null, last: '2026-10-29', source: 'https://ir.aboutamazon.com/events/default.aspx', checked: D },
  MSFTc: { next: null, last: '2026-10-28', source: 'https://www.microsoft.com/en-us/investor/default', checked: D },
  MUc: { next: null, last: '2026-12-17', source: 'https://investors.micron.com/events-and-presentations/default.aspx', checked: D },
  HIMSc: { next: null, last: '2026-11-09', source: 'https://investors.hims.com/events-and-presentations/events-calendar/default.aspx', checked: D },
  ORCLc: { next: null, last: '2026-12-14', source: 'https://investor.oracle.com/events-and-presentations/default.aspx', checked: D },
  AMDc: { next: null, last: '2026-11-03', source: 'https://ir.amd.com/news-events/ir-calendar', checked: D },
  MRVLc: { next: null, last: '2026-12-01', source: 'https://investor.marvell.com/news-events/ir-calendar', checked: D },
  BILIc: { next: null, last: '2026-11-24', source: 'https://ir.bilibili.com/en/news-and-events/?tab=event-calendar', checked: D },
  WRDc: { next: null, last: '2026-11-20', source: 'https://ir.weride.ai', checked: D },

  // No announced date found: the investor site can't be read by a script, so this is a search of filings, press releases
  // and news. `source` is the page to open by hand next time.
  TSLAc: { next: null, last: '2026-10-21', source: 'https://ir.tesla.com', via: 'secondhand', checked: D },
  PLTRc: { next: null, last: '2026-11-02', source: 'https://investors.palantir.com/events', via: 'secondhand', checked: D },
  MSTRc: { next: null, source: 'https://www.strategy.com/investor-relations', via: 'secondhand', checked: D },
  SNDKc: { next: null, last: '2026-10-29', source: 'https://investor.sandisk.com', via: 'secondhand', checked: D },
  SPCXc: { next: null, last: '2026-10-20', source: 'https://ir.spacex.com', via: 'secondhand', checked: D },
  AVGOc: { next: null, last: '2026-12-09', source: 'https://investors.broadcom.com', via: 'secondhand', checked: D },
  LLYc: { next: null, last: '2026-10-29', source: 'https://investor.lilly.com/webcasts-and-presentations', via: 'secondhand', checked: D },
  ARMc: { next: null, last: '2026-11-04', source: 'https://investors.arm.com', via: 'secondhand', checked: D },
  SKHYc: { next: null, source: 'https://www.skhynix.com/ir', via: 'secondhand', checked: D },
  PDDc: { next: null, last: '2026-11-19', source: 'https://investor.pddholdings.com', via: 'secondhand', checked: D },
  LIc: { next: null, last: '2026-11-25', source: 'https://ir.lixiang.com', via: 'secondhand', checked: D },
  BIDUc: { next: null, last: '2026-11-16', source: 'https://ir.baidu.com', via: 'secondhand', checked: D },
  NIOc: { next: null, last: '2026-12-01', source: 'https://ir.nio.com', via: 'secondhand', checked: D },
  SEc: { next: null, source: 'https://www.sea.com/investor/home', via: 'secondhand', checked: D },
  HSAIc: { next: null, last: '2026-11-10', source: 'https://investor.hesaitech.com', via: 'secondhand', checked: D },
  // Listed in 2026; no report as a public company yet.
  ANTc: { next: null, source: 'https://finance.yahoo.com/markets/stocks/articles/anthropic-earnings-date-ant-reports-000000120.html', via: 'secondhand', checked: D },
};

const DAY_MS = 86_400_000;
/** "No announced date" counts for this long after a check: companies give two to four weeks' notice. */
export const EARNINGS_CHECK_DAYS = 14;
/** The reminder starts this many days after a check, before the plan starts saying it couldn't confirm. */
export const EARNINGS_REMIND_DAYS = 12;

const nyDate = (now: number) => new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const daysFrom = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** The next announced report (null: none known) and the day we last looked. `checkedOn` is null once that check is too old
 *  to vouch for the answer: 14 days with no known date, two days after a known one is due a re-check (daysLate), or a
 *  known date that has passed. The date itself is still given, so a buy still waits for it. */
export function nextEarnings(symbol: string, now = Date.now(), dates = EARNINGS_DATES): { date: string | null; checkedOn: string | null } {
  const e = dates[symbol];
  if (!e) return { date: null, checkedOn: null };
  const today = nyDate(now);
  if (e.next && e.next >= today) return { date: e.next, checkedOn: daysLate(e, today) <= EARNINGS_CHECK_DAYS - EARNINGS_REMIND_DAYS ? e.checked : null };
  const age = daysFrom(e.checked, today);
  // -1: checked on a day New York hasn't reached yet (a check made in the European morning).
  return { date: null, checkedOn: !e.next && age >= -1 && age <= EARNINGS_CHECK_DAYS ? e.checked : null };
}

/** Days past the point where an entry needs a look (negative: not yet). With no known date, EARNINGS_REMIND_DAYS after the
 *  check. With one, the day after it; and before it, because companies move dates: a check over 30 days old, or over 14
 *  days old once the report is within 14 days (the longest earnings wait a plan offers). */
function daysLate(e: EarningsEntry, today: string): number {
  const age = daysFrom(e.checked, today);
  if (!e.next) return age - EARNINGS_REMIND_DAYS;
  const toGo = daysFrom(today, e.next);
  if (toGo < 0) return -toGo - 1;
  return Math.max(age - 31, Math.min(14 - toGo, age - 15));
}

/** Stocks to check again, and whether to say so today: on the day one comes due, then every other day until it is done. */
export function earningsChecksDue(now = Date.now(), dates = EARNINGS_DATES, symbols = STOCKS.map((s) => s.symbol)): { due: string[]; remind: boolean } {
  const today = nyDate(now);
  const due: string[] = [];
  let remind = false;
  for (const sym of symbols) {
    const e = dates[sym];
    const late = e ? daysLate(e, today) : 0;
    if (late < 0) continue;
    due.push(sym);
    if (late % 2 === 0) remind = true;
  }
  return { due, remind };
}

/** Past reports to add to the history: old enough for the reaction day's close to have settled. Only `last`, never a
 *  `next` that has passed: a postponed report would be stored for good as a move that never was. */
export function recentReports(now = Date.now(), dates = EARNINGS_DATES): { symbol: string; date: string }[] {
  const today = nyDate(now);
  return Object.entries(dates).flatMap(([symbol, { last }]) => {
    const age = last ? daysFrom(last, today) : -1;
    return last && age >= 4 && age <= 90 ? [{ symbol, date: last }] : [];
  });
}
