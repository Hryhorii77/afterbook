import { beforeEach, describe, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ sent: [] as string[], ok: true, auth: true }));
vi.mock('@/lib/server/redis', () => ({ redis: null }));
vi.mock('@/lib/server/sharedSecret', () => ({ cronAuthorized: () => w.auth }));
vi.mock('@/lib/alerts/telegram', () => ({ sendTelegramMessageOk: async (_: string, t: string) => (w.sent.push(t), w.ok) }));

import { NextRequest } from 'next/server';
import { GET } from '../app/api/cron/earnings-sync/route';
import { EARNINGS_DATES, earningsChecksDue, nextEarnings, recentReports, type EarningsEntry } from '../lib/stocks/earningsDates';
import { STOCKS } from '../lib/stocks/tokens';

const at = (d: string) => Date.parse(`${d}T17:00:00Z`);
const entry = (o: Partial<EarningsEntry>): Record<string, EarningsEntry> => ({ X: { next: null, source: 'https://x.test', checked: '2027-01-01', ...o } });

describe('EARNINGS_DATES', () => {
  it('has a well-formed entry for every tracked stock and nothing else', () => {
    expect(Object.keys(EARNINGS_DATES).sort()).toEqual(STOCKS.map((s) => s.symbol).sort());
    for (const [sym, e] of Object.entries(EARNINGS_DATES)) {
      for (const d of [e.next, e.last, e.checked]) if (d) expect(new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10), sym).toBe(d);
      expect(e.source, sym).toMatch(/^https:\/\//);
      if (e.next) expect(e.next >= e.checked, `${sym}: next is before the check`).toBe(true);
      if (e.last) expect(e.last <= e.checked, `${sym}: last is after the check`).toBe(true);
    }
  });
});

describe('nextEarnings', () => {
  it('gives an announced date through its own day in New York, then knows nothing until checked again', () => {
    const d = entry({ next: '2027-01-21' });
    expect(nextEarnings('X', at('2027-01-21'), d).date).toBe('2027-01-21');
    // 03:00 UTC on the 22nd is still the 21st in New York.
    expect(nextEarnings('X', Date.parse('2027-01-22T03:00:00Z'), d).date).toBe('2027-01-21');
    expect(nextEarnings('X', at('2027-01-22'), d)).toEqual({ date: null, checkedOn: null });
  });
  it('stops vouching for a known date two days after its re-check is due, but still gives it', () => {
    const d = entry({ next: '2027-02-18' });
    expect(nextEarnings('X', at('2027-02-03'), d)).toEqual({ date: '2027-02-18', checkedOn: '2027-01-01' });
    expect(nextEarnings('X', at('2027-02-04'), d)).toEqual({ date: '2027-02-18', checkedOn: null });
    const near = entry({ next: '2027-01-20' });
    expect(nextEarnings('X', at('2027-01-18'), near).checkedOn).toBe('2027-01-01');
    expect(nextEarnings('X', at('2027-01-19'), near).checkedOn).toBeNull();
  });
  it('trusts "none found" for 14 days', () => {
    expect(nextEarnings('X', at('2027-01-15'), entry({}))).toEqual({ date: null, checkedOn: '2027-01-01' });
    expect(nextEarnings('X', at('2027-01-16'), entry({}))).toEqual({ date: null, checkedOn: null });
    expect(nextEarnings('Y', at('2027-01-02'), entry({}))).toEqual({ date: null, checkedOn: null });
  });
});

describe('earningsChecksDue', () => {
  const due = (day: string, o: Partial<EarningsEntry> = {}) => earningsChecksDue(at(day), entry(o), ['X']);
  it('reminds at 12 days, then every other day', () => {
    expect(due('2027-01-12')).toEqual({ due: [], remind: false });
    const reminded = Array.from({ length: 20 }, (_, i) => `2027-01-${13 + i}`).filter((d) => d <= '2027-01-31' && due(d).remind);
    expect(reminded).toEqual(['2027-01-13', '2027-01-15', '2027-01-17', '2027-01-19', '2027-01-21', '2027-01-23', '2027-01-25', '2027-01-27', '2027-01-29', '2027-01-31']);
    expect(due('2027-01-14').due).toEqual(['X']);
  });
  it('asks for a known date the day after the report, and flags a stock with no entry', () => {
    expect(due('2027-02-18', { next: '2027-02-18', checked: '2027-02-10' }).due).toEqual([]);
    expect(due('2027-02-19', { next: '2027-02-18', checked: '2027-02-10' })).toEqual({ due: ['X'], remind: true });
    expect(earningsChecksDue(at('2027-01-02'), {}, ['X'])).toEqual({ due: ['X'], remind: true });
  });
});

describe('earningsChecksDue before a known report (companies move dates)', () => {
  const due = (day: string, next: string) => earningsChecksDue(at(day), entry({ next }), ['X']);
  it('asks again when the check is over 30 days old, or over 14 with the report within 14 days', () => {
    expect(due('2027-01-31', '2027-03-20').due).toEqual([]);
    expect(due('2027-02-01', '2027-03-20')).toEqual({ due: ['X'], remind: true });
    expect(due('2027-01-15', '2027-01-20').due).toEqual([]);
    expect(due('2027-01-16', '2027-01-20')).toEqual({ due: ['X'], remind: true });
    expect(due('2027-01-20', '2027-02-04').due).toEqual([]);
    expect(due('2027-01-21', '2027-02-04')).toEqual({ due: ['X'], remind: true });
  });
});

describe('recentReports', () => {
  it('lists the last report from 4 to 90 days after it, never a next date that merely passed', () => {
    const d = entry({ last: '2026-10-20', next: '2027-01-21' });
    expect(recentReports(at('2027-01-24'), d)).toEqual([]);
    expect(recentReports(at('2027-01-25'), d)).toEqual([]);
    expect(recentReports(at('2027-01-25'), entry({ last: '2027-01-21' }))).toEqual([{ symbol: 'X', date: '2027-01-21' }]);
    expect(recentReports(at('2027-01-24'), entry({ last: '2027-01-21' }))).toEqual([]);
    expect(recentReports(at('2026-12-21'), d)).toEqual([{ symbol: 'X', date: '2026-10-20' }]);
  });
});

describe('earnings-sync cron', () => {
  beforeEach(() => {
    Object.assign(w, { sent: [], ok: true, auth: true });
    vi.stubEnv('TELEGRAM_ADMIN_CHAT_ID', '1');
    vi.useFakeTimers({ toFake: ['Date'] });
    return () => (vi.useRealTimers(), vi.unstubAllEnvs());
  });
  const run = async (day: string) => {
    vi.setSystemTime(at(day));
    return (await GET(new NextRequest('http://local/api/cron/earnings-sync'))).json();
  };
  it('refuses a caller without the secret', async () => {
    w.auth = false;
    expect((await GET(new NextRequest('http://local/api/cron/earnings-sync'))).status).toBe(401);
    expect(w.sent).toEqual([]);
  });
  it('names the stocks when some are due', async () => {
    const newest = Object.values(EARNINGS_DATES).map((e) => e.checked).sort().at(-1)!;
    const later = new Date(at(newest) + 400 * 86_400_000).toISOString().slice(0, 10);
    // Far enough out that every entry is due; walk a week so a reminder day is hit.
    for (let i = 0; i < 7; i++) await run(new Date(at(later) + i * 86_400_000).toISOString().slice(0, 10));
    expect(w.sent.length).toBeGreaterThan(0);
    expect(w.sent[0]).toMatch(/NVDAc/);
  });
  it('says so when the reminder could not be sent', async () => {
    w.ok = false;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    let failed = false;
    for (let i = 0; i < 7; i++) failed ||= (await run(new Date(at('2028-06-01') + i * 86_400_000).toISOString().slice(0, 10))).ok === false;
    expect(failed).toBe(true);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
