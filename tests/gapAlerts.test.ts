// The agents' off-hours gap alerts (2026-12-22): the rules, the cron's one key, and the paid route.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const fx = vi.hoisted(() => ({ saved: null as unknown, fail: false, sets: 0, gets: 0, rows: null as unknown, opens: null as unknown }));
vi.mock('server-only', () => ({}));
vi.mock('@x402/next', () => ({ withX402: (h: unknown) => h }));
vi.mock('../lib/server/x402', () => ({ x402Configured: true, getX402Server: () => ({}), X402_PAYOUT_ADDRESS: '0x0000000000000000000000000000000000000001', X402_NETWORK: 'eip155:8453', X402_PRICE: '$0.02' }));
vi.mock('../lib/server/redis', () => ({
  redis: {
    get: async () => {
      fx.gets++;
      if (fx.fail) throw new Error('down');
      return fx.saved;
    },
    set: async (_k: string, v: unknown) => {
      fx.sets++;
      fx.saved = JSON.parse(JSON.stringify(v));
    },
  },
}));
vi.mock('../lib/market/openGapsStore', () => ({ getOpenGaps: async () => fx.opens, liveRows: async () => fx.rows }));

import { gapAlertsBehind, nextGapAlerts, parseGapAlerts, selectGapAlerts, type SavedGapAlerts } from '../lib/market/gapAlerts';
import { recordGapAlerts } from '../lib/market/gapAlertsStore';
import { precheck } from '../lib/server/x402Precheck';
import { GET } from '../app/api/v1/x402/gap-alerts/route';

const MIN = 60_000;
// Saturday 2026-12-19, noon in New York.
const SAT = Date.parse('2026-12-19T17:00:00Z');
const row = (basisBp: number | null, o: object = {}) => ({ symbol: 'NVDAc', basisBp, cashStale: false, depthUsd: 4_000_000, usdcDepthUsd: 2_000_000, stockDepthUsd: 2_000_000, ...o });
/** Runs the job over a list of gaps, 5 minutes apart. */
const walk = (gaps: (number | null | object)[], start = SAT, prev: SavedGapAlerts | null = null) =>
  gaps.reduce<SavedGapAlerts | null>((s, g, i) => nextGapAlerts(s, [(typeof g === 'object' && g ? g : row(g as number)) as never], start + i * 5 * MIN), prev)!;
const at = (s: SavedGapAlerts, level: number) => s.events.filter((e) => e.levelBp === level);

describe('nextGapAlerts', () => {
  it('alerts once per level passed, with what the market is shut for', () => {
    const s = walk([50, 162.44, 170, 320]);
    expect(at(s, 100)).toHaveLength(1);
    expect(at(s, 150)).toEqual([{ ts: SAT + 5 * MIN, symbol: 'NVDAc', levelBp: 150, gapBp: 162.4, depthUsd: 4_000_000, after: 'weekend' }]);
    expect(at(s, 300)[0].ts).toBe(SAT + 15 * MIN);
    expect(at(s, 500)).toHaveLength(0);
  });
  it('alerts again only after falling to 80% of the level, or on the other side', () => {
    expect(at(walk([160, 125, 160]), 150)).toHaveLength(1);
    expect(at(walk([160, 120, 160]), 150)).toHaveLength(2);
    expect(at(walk([160, -160]), 150).map((e) => e.gapBp)).toEqual([160, -160]);
  });
  it('a reading that can’t be trusted neither alerts nor re-arms', () => {
    for (const bad of [row(null), row(5, { cashStale: true }), row(5, { depthUsd: null }), row(5, { depthUsd: 200_000 }), row(5, { usdcDepthUsd: 10 })]) {
      expect(at(walk([160, bad, 160]), 150)).toHaveLength(1);
    }
    expect(at(walk([row(900, { depthUsd: 200_000 })]), 150)).toHaveLength(0);
    expect(at(walk([row(900, { usdcDepthUsd: 10 })]), 150)).toHaveLength(0);
  });
  it('a new break starts afresh, and alerts are dropped after 7 days', () => {
    const s = walk([160]);
    const monday = Date.parse('2026-12-22T02:00:00Z');
    const next = walk([160], monday, s);
    expect(at(next, 150).map((e) => e.after)).toEqual(['weekend', 'overnight']);
    expect(at(walk([50], SAT + 7 * 86_400_000 + MIN, s), 150)).toHaveLength(0);
  });
});

describe('recordGapAlerts (the cron)', () => {
  beforeEach(() => Object.assign(fx, { saved: null, fail: false, sets: 0, gets: 0 }));
  const tape = { rows: [row(160)] } as never;
  it('writes only while the market is fully shut, and not from a carried-over tape', async () => {
    expect(await recordGapAlerts(tape, Date.parse('2026-12-21T16:00:00Z'))).toBeNull(); // open
    expect(await recordGapAlerts(tape, Date.parse('2026-12-21T22:00:00Z'))).toBeNull(); // after-hours
    expect(await recordGapAlerts({ rows: [row(160)], error: 'old' } as never, SAT)).toBeNull();
    expect(fx.gets + fx.sets).toBe(0);
    expect(await recordGapAlerts(tape, SAT)).toBe(2);
    expect(await recordGapAlerts(tape, SAT + 5 * MIN)).toBe(0);
    expect([fx.gets, fx.sets]).toEqual([2, 2]);
  });
  it('a failed read never overwrites the saved alerts', async () => {
    fx.fail = true;
    await expect(recordGapAlerts(tape, SAT)).rejects.toThrow();
    expect(fx.sets).toBe(0);
  });
});

describe('parseGapAlerts', () => {
  const parse = (q: string) => parseGapAlerts(new URLSearchParams(q), (s) => (/^(nvdac|antc)$/i.test(s) ? (/^n/i.test(s) ? 'NVDAc' : 'ANTc') : null), SAT);
  it('defaults to 150 bp over the last day, and never looks back past 7 days', () => {
    expect(parse('')).toEqual({ symbols: [], minBp: 150, since: SAT - 86_400_000 });
    expect(parse('symbols=nvdac,NVDAc&minBp=300&since=1600000000000')).toEqual({ symbols: ['NVDAc'], minBp: 300, since: SAT - 7 * 86_400_000 });
  });
  it('refuses a level that has no alerts, seconds, the future and unknown stocks', () => {
    expect(parse('minBp=120')).toMatch(/minBp must be one of: 100, 150/);
    expect(parse(`since=${SAT / 1000}`)).toMatch(/epoch milliseconds/);
    expect(parse(`since=${SAT + 3_600_000}`)).toMatch(/not in the future/);
    expect(parse('symbols=ZZZ')).toBe('unknown symbol: ZZZ');
  });
  it('runs before the paywall', () => {
    expect(precheck('gap-alerts', new URLSearchParams('minBp=120'))).toMatch(/minBp/);
    expect(precheck('gap-alerts', new URLSearchParams('symbols=NVDAc&minBp=100'))).toBeNull();
    expect(precheck('gap-alerts', new URLSearchParams('symbol=NVDAc'))).toMatch(/unknown parameter: symbol/);
  });
});

describe('gapAlertsBehind', () => {
  it('only once the market has been shut for 20 minutes with no run', () => {
    expect(gapAlertsBehind({ at: SAT - 5 * MIN }, SAT)).toBe(false);
    expect(gapAlertsBehind({ at: SAT - 30 * MIN }, SAT)).toBe(true);
    const mon8pm = Date.parse('2026-12-22T01:00:00Z');
    expect(gapAlertsBehind({ at: SAT }, mon8pm + 10 * MIN)).toBe(false);
    expect(gapAlertsBehind({ at: SAT }, mon8pm - 60 * MIN)).toBe(false); // after-hours: no runs expected
  });
});

describe('/api/v1/x402/gap-alerts', () => {
  let ip = 0;
  const call = (q = '') => GET(new NextRequest(`https://afterbook.app/api/v1/x402/gap-alerts${q}`, { headers: { 'x-forwarded-for': `198.18.2.${++ip}` } }));
  const event = (o: object = {}) => ({ ts: Date.now() - 60 * MIN, symbol: 'NVDAc', levelBp: 150, gapBp: 162.4, depthUsd: 4_000_000, after: 'weekend', ...o });
  beforeEach(() => {
    fx.fail = false;
    fx.rows = [{ symbol: 'NVDAc', basisBp: 90.04, cashPriceType: 'regular', cashStale: false, thinPool: false }];
    fx.opens = { stocks: { NVDAc: { summary: { all: { opens: 21 } } } } };
    fx.saved = { at: Date.now(), open: 'x', state: {}, events: [event({ levelBp: 100 }), event(), event({ symbol: 'ANTc' }), event({ ts: Date.now() - 48 * 60 * MIN })] };
  });
  it('gives the new alerts at this level, the gap now, the past opens, and where to start next time', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const b = await res.json();
    expect(b.alerts).toHaveLength(1);
    expect(b.alerts[0]).toMatchObject({ symbol: 'NVDAc', levelBp: 150 });
    expect(b.stocks).toEqual({ NVDAc: { now: { gapBp: 90, against: 'regular', stale: false, thinPool: false }, past: { all: { opens: 21 } } } });
    expect(b.nextSince).toBe((fx.saved as { at: number }).at);
    expect(b.note).toMatch(/not a forecast/);
    // Passing nextSince back: nothing new, not charged.
    const again = await call(`?since=${b.nextSince}`);
    expect(again.status).toBe(422);
    expect(await again.json()).toMatchObject({ alerts: [], charged: false, nextSince: b.nextSince });
  });
  it('a held new listing only when named', async () => {
    expect((await (await call('?symbols=ANTc')).json()).alerts.map((a: { symbol: string }) => a.symbol)).toEqual(['ANTc']);
    expect(selectGapAlerts(fx.saved as never, { symbols: [], minBp: 150, since: 0 }, (s) => s === 'ANTc').every((a) => a.symbol !== 'ANTc')).toBe(true);
  });
  it('never saved, or Redis down: a 503, never "nothing new"', async () => {
    fx.saved = null;
    expect((await call()).status).toBe(503);
    fx.fail = true;
    expect((await call()).status).toBe(503);
  });
  it('the live gap or the past opens missing leaves them null, with the alerts still there', async () => {
    fx.rows = null;
    fx.opens = null;
    expect((await (await call()).json()).stocks).toEqual({ NVDAc: { now: null, past: null } });
  });
});
