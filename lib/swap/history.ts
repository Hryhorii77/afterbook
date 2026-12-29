import type { CbStock } from '@/lib/stocks/tokens';
import type { TapeRow } from '@/lib/market/tape';
import type { Lang } from '@/lib/i18n/lang';
import type { WalletTrade } from './profit';
import { classifyAction, type CorporateAction } from '@/lib/stocks/multiplierActions';
import { sharesPerToken } from './simpleTrade';

// Simple's History page (plan task 29): a wallet's trades through Afterbook, by day. Display only. Pure.

export type HistoryFilter = 'all' | 'buy' | 'sell';
export const HISTORY_FILTERS: readonly HistoryFilter[] = ['all', 'buy', 'sell'];

/** A moment's calendar day as "2026-12-29", in `timeZone` (the device's own when left out). */
export function dayKey(at: number, timeZone?: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** The calendar day before, never "24 hours ago": a day is 23 or 25 hours long when the clocks change. */
const dayBefore = (key: string) => new Date(Date.parse(`${key}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** "Today", "Yesterday", "26 December", or "26 December 2025" when it isn't this year. */
export function dayName(at: number, now: number, lang: Lang, words: { today: string; yesterday: string }, timeZone?: string): string {
  const [day, today] = [dayKey(at, timeZone), dayKey(now, timeZone)];
  if (day === today) return words.today;
  if (day === dayBefore(today)) return words.yesterday;
  const year = day.slice(0, 4) === today.slice(0, 4) ? {} : ({ year: 'numeric' } as const);
  return new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-GB', { timeZone, day: 'numeric', month: 'long', ...year }).format(at);
}

export const timeOf = (at: number, lang: Lang, timeZone?: string) => new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(at);

/** The trades the filter keeps, newest first, one group a day. */
export function tradesByDay(trades: readonly WalletTrade[], filter: HistoryFilter, timeZone?: string): { day: string; trades: WalletTrade[] }[] {
  const days = new Map<string, WalletTrade[]>();
  for (const trade of [...trades].sort((a, b) => b.at - a.at)) {
    if (filter !== 'all' && trade.side !== filter) continue;
    const day = dayKey(trade.at, timeZone);
    days.set(day, [...(days.get(day) ?? []), trade]);
  }
  return [...days].map(([day, list]) => ({ day, trades: list }));
}

/**
 * A trade's shares and the dollars per share. Null, never a guess, when the log has no tokens for it or shares per token
 * isn't known. A split since the trade counts, as on Home (one token is then several shares); a dividend since doesn't:
 * it raises shares per token a little, and would make a finished trade look bigger than it was. `actions` is written once a
 * day: while it and today's shares per token are a split apart, one of them is behind, so the shares aren't known; nor are they
 * when it couldn't be read (null).
 */
export function tradeShares(trade: Pick<WalletTrade, 'tokens' | 'usd' | 'at'>, stock: Pick<CbStock, 'decimals' | 'symbol'> | undefined, row: TapeRow | undefined, actions: readonly CorporateAction[] | null): { shares: number; perShare: number } | null {
  const now = row ? sharesPerToken(row) : null;
  if (!trade.tokens || !stock || !now || !actions) return null;
  const all = actions.filter((a) => a.symbol === stock.symbol).sort((a, b) => a.atMs - b.atMs);
  const since = all.filter((a) => a.atMs > trade.at).map(classifyAction);
  const behind = all.length ? now / classifyAction(all[all.length - 1]).to : 1;
  if (behind >= 1.2 || behind <= 1 / 1.2) return null; // more than a dividend (classifyAction)
  let per = since.length ? since[0].from : now;
  for (const { kind, from, to } of since) if (kind !== 'dividend') per = per && from && (per * to) / from;
  const shares = per && (Number(trade.tokens) / 10 ** stock.decimals) * per;
  return shares ? { shares, perShare: trade.usd / shares } : null;
}
