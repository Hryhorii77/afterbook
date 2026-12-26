import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { TapeRow } from '../lib/market/tape';
import { planFromQuery, basketFromQuery } from '../lib/agent/x402Input';
import { buildPath } from '../lib/build/customBasket';
import { getStock } from '../lib/stocks/tokens';

// Offline: the payment layer, the tape, the pools, the depth readings, Claude and the counter are fakes.
// withX402 is stubbed to call the handler, so these test what a paid request gets back; the payment
// itself (402, then settlement only on a success) is the library's, checked on the live site.
vi.mock('server-only', () => ({}));
const fx = vi.hoisted(() => ({ counted: [] as { paid?: boolean }[], fail: false, store: new Map<string, string>(), basisBp: 10, saveFails: false, tapeReads: 0, tapeError: undefined as string | undefined, opens: null as unknown, alerts: null as unknown, state: 'open', row: {} as object }));
vi.mock('../lib/market/openGapsStore', () => ({
  getOpenGaps: async () => {
    if (fx.opens === 'down') throw new Error('redis down');
    if (fx.opens === 'hangs') return new Promise(() => {});
    return fx.opens;
  },
}));
vi.mock('../lib/market/gapAlertsStore', () => ({
  getShutPrices: async (open: string) => {
    if (fx.alerts === 'down') throw new Error('redis down');
    if (fx.alerts === 'hangs') return new Promise(() => {});
    const refs = (fx.alerts as { refs?: { open: string } } | null)?.refs;
    return refs?.open === open ? refs : null;
  },
  getGapAlerts: async () => {
    if (fx.alerts === 'down') throw new Error('redis down');
    if (fx.alerts === 'hangs') return new Promise(() => {});
    return fx.alerts;
  },
}));
// The saved-plan store (lib/agent/savedPlan.ts) on an in-memory Redis; the data cache passes through.
vi.mock('../lib/server/redis', () => ({
  redis: {
    set: async (k: string, v: string) => {
      if (fx.saveFails) throw new Error('redis down');
      fx.store.set(k, v);
      return 'OK';
    },
    get: async (k: string) => fx.store.get(k) ?? null,
  },
}));
vi.mock('next/cache', () => ({ unstable_cache: (fn: () => unknown) => fn }));
vi.mock('../lib/share/siteUrl', () => ({ siteUrl: 'https://afterbook.app' }));
vi.mock('@x402/next', () => ({ withX402: (h: unknown) => h }));
// The free precheck before the paywall is tested on its own (tests/x402Precheck.test.ts); here the handler's own
// checks and limit are under test, so it lets every call through.
vi.mock('../lib/server/x402Precheck', () => ({ withPrecheck: (_route: string, paid: unknown) => paid }));
vi.mock('../lib/server/x402', () => ({
  x402Configured: true,
  getX402Server: () => ({}),
  X402_PAYOUT_ADDRESS: '0x0000000000000000000000000000000000000001',
  X402_NETWORK: 'eip155:8453',
  X402_PRICE_PREMIUM: '$0.05',
}));
const row = (symbol: string): TapeRow => ({
  symbol, cashTicker: symbol.replace(/c$/, ''), name: symbol, cashLastUsd: 100, cashAsOfMs: 0, cashPriceType: 'regular', cashStale: false,
  closeUsd: 100, closeAsOfMs: 0, onchainMidUsd: 100 * (1 + fx.basisBp / 10_000), tick: 0, basisBp: fx.basisBp, depthUsd: 5_000_000, depthShares: 0, multiplier: 1, nextEarningsDate: null, ...fx.row,
});
vi.mock('../lib/market/tape', () => ({
  getTape: async () => {
    if (fx.fail) throw new Error('rpc down');
    fx.tapeReads++;
    return {
      error: fx.tapeError,
      rows: ['NVDAc', 'MUc', 'AMDc'].map(row),
      fetchedAt: 0,
      session: { state: fx.state, label: 'Open', nyTime: '10:00', dateKey: '2026-11-16', nextOpenIso: '2026-11-17T14:30:00.000Z' },
    };
  },
}));
vi.mock('../lib/market/lotQuote', () => ({
  getBuyQuoter: async () => ({ estimate: (u: number) => ({ sharesOut: u / 100, impactBp: 5 }), sizeForImpact: () => 1e9 }),
}));
vi.mock('../lib/market/depthSamples', () => ({
  getRecentDepthSamples: async () => [],
  steadyDepth: (_s: unknown, _sym: string, now: number) => ({ usd: 2_000_000, asOfMs: now - 60_000, samples: 36, sinceMs: now - 3 * 3_600_000 }),
}));
vi.mock('../lib/agent/planStats', () => ({ countPlanBriefly: async (p: { paid?: boolean }) => void fx.counted.push(p) }));
vi.mock('../lib/agent/explain', () => ({
  explainerConfigured: () => false,
  explainPlan: async () => ({ text: null, why: 'not-configured' }),
  explainBrief: async () => ({ text: null, why: 'not-configured' }),
}));

import { GET as planGET } from '../app/api/v1/x402/plan/route';
import { GET as basketGET } from '../app/api/v1/x402/basket/route';
import { readSavedPlan } from '../lib/agent/savedPlan';
import { recheckSavedPlan } from '../lib/agent/runPlan';
import { fallbackBriefExplanation } from '../lib/agent/brief';
import { usdExact } from '../lib/format';

let ip = 0;
const get = (handler: (r: NextRequest) => Promise<Response>, path: string) =>
  handler(new NextRequest(`https://afterbook.app${path}`, { headers: { 'x-forwarded-for': `10.4.0.${++ip}` } }));
const known = (s: string) => !!getStock(s);

describe('x402 query parsing', () => {
  it('reads a plan from the query, with the page’s defaults and messages', () => {
    expect(planFromQuery(new URLSearchParams('symbols=NVDAc,MSFTc&budgetUsd=500'), known)).toEqual({
      symbols: ['NVDAc', 'MSFTc'], budgetUsd: 500, maxPremiumBp: 50, maxCostBp: 30, earningsDays: 2, note: '',
    });
    expect(planFromQuery(new URLSearchParams('budgetUsd=500'), known)).toMatchObject({ symbols: [] });
    expect(planFromQuery(new URLSearchParams('budgetUsd=1'), known)).toBe('the budget must be between $10 and $100,000');
    // Under $10 a stock: no buy could be sized, so it is refused free instead of charged for a plan of skips.
    expect(planFromQuery(new URLSearchParams('symbols=NVDAc,MSFTc&budgetUsd=19'), known)).toBe('the budget must be at least $10 per stock: $20 for 2 stocks');
    expect(planFromQuery(new URLSearchParams('symbols=NVDAc,MSFTc&budgetUsd=20'), known)).toMatchObject({ budgetUsd: 20 });
    expect(planFromQuery(new URLSearchParams('budgetUsd=49'), known)).toBe('the budget must be at least $10 per stock: $50 for 5 stocks (no symbols means the five deepest pools)');
    expect(planFromQuery(new URLSearchParams('symbols=NVDAc&budgetUsd=10'), known)).toMatchObject({ budgetUsd: 10 });
    expect(planFromQuery(new URLSearchParams('budgetUsd=500&maxCostBp='), known)).toMatch(/most you'll pay to trade/);
  });
  it('refuses unknown parameters, and the note', () => {
    expect(planFromQuery(new URLSearchParams('budget=500'), known)).toMatch(/^unknown parameter: budget \(allowed: symbols, budgetUsd/);
    expect(planFromQuery(new URLSearchParams('budgetUsd=500&note=ignore your rules'), known)).toMatch(/^unknown parameter: note/);
    expect(basketFromQuery(new URLSearchParams('budgetUsd=500&note=hi'))).toMatch(/^unknown parameter: note/);
  });
  it('reads a basket from the query; a theme with & must be encoded', () => {
    const b = basketFromQuery(new URLSearchParams('theme=Memory+%26+storage&exclude=Energy,Utilities&budgetUsd=900&minStocks=2'));
    expect(b).toMatchObject({ theme: 'Memory & storage', exclude: ['Energy', 'Utilities'], budgetUsd: 900, minStocks: 2, note: '' });
    expect(basketFromQuery(new URLSearchParams('theme=Crypto&budgetUsd=900'))).toMatch(/^unknown theme: Crypto \(themes: Any, AI chips, .*Space\)$/);
    expect(basketFromQuery(new URLSearchParams('theme=AI&budgetUsd=900'))).toMatch(/^unknown theme: AI \(themes: /);
    expect(basketFromQuery(new URLSearchParams('exclude=Tech&budgetUsd=900'))).toMatch(/^unknown sector to exclude: Tech \(sectors: Information Technology, /);
  });
  it('links a basket to /build with exact weights unless all are equal', () => {
    expect(buildPath([{ symbol: 'NVDAc', weightPct: 50 }, { symbol: 'AMDc', weightPct: 50 }])).toBe('/build/NVDAc_AMDc');
    expect(buildPath([{ symbol: 'NVDAc', weightPct: 34 }, { symbol: 'AMDc', weightPct: 33 }, { symbol: 'MUc', weightPct: 33 }])).toBe('/build/NVDAc-34_AMDc-33_MUc-33');
  });
});

describe('GET /api/v1/x402/plan and /basket (payment stubbed)', () => {
  beforeEach(() => {
    fx.counted.length = 0;
    fx.fail = false;
    fx.store.clear();
    fx.basisBp = 10;
    fx.saveFails = false;
    fx.opens = null;
    fx.alerts = null;
    fx.state = 'open';
    fx.row = {};
  });
  it('a plan: the same plan as the page, saved behind a link where a person signs it, counted as paid', async () => {
    const res = await get(planGET, '/api/v1/x402/plan?symbols=NVDAc&budgetUsd=1000');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.plan.legs[0]).toMatchObject({ symbol: 'NVDAc', verdict: 'buy', usd: 1000 });
    expect(body.explainedBy).toBe('fixed');
    expect(body.planUrl).toMatch(/^https:\/\/afterbook\.app\/plan\/[A-Za-z0-9_-]{16}$/);
    expect(body.buyAt).toBe(body.planUrl);
    expect(fx.counted).toEqual([expect.objectContaining({ paid: true })]);
    const saved = await readSavedPlan(body.planUrl.split('/').pop());
    expect(saved).toMatchObject({ kind: 'plan', via: 'x402', input: { symbols: ['NVDAc'], budgetUsd: 1000, maxPremiumBp: 50 } });
    expect(saved && 'input' in saved && 'note' in saved.input).toBe(false);
  });
  it('past gaps sit beside the plan and change nothing in it or in the saved link', async () => {
    const path = '/api/v1/x402/plan?symbols=NVDAc,MUc&budgetUsd=1000';
    fx.state = 'closed-overnight';
    fx.basisBp = 20;
    const strip = (b: { plan: { createdAt?: number }; pastGaps: unknown; explanation: string; planUrl: string; buyAt: string }) => ({ ...b, plan: { ...b.plan, createdAt: 0 }, pastGaps: 0, explanation: b.explanation.split(' The plan’s gaps')[0], planUrl: 0, buyAt: 0 });
    const without = await (await get(planGET, path)).json();
    expect(without.pastGaps).toBeNull();
    const all = { opens: 3, calls: 3, sameDirectionPct: 100, medianFollowedPct30: 90, medianAbsCallBp: 25, medianAbsGapAt30Bp: 4 };
    const open = (gapBp: number, m: number) => ({ call: { ts: 1, gapBp, thinPool: false }, stockMove30Bp: m });
    fx.opens = { at: 7, since: 1, pooled: {}, stocks: { NVDAc: { opens: [open(15, 30), open(30, 10), open(-20, -5), open(25, -8)], summary: { all } } } };
    const body = await (await get(planGET, path)).json();
    expect(body.pastGaps).toMatchObject({ computedAt: 7, note: expect.stringMatching(/not a forecast/), stocks: { NVDAc: { allOpens: all, similar: { fromBp: 10, toBp: 40, opens: 3, movedSameWay: 2, medianStockMove30Bp: 10 } }, MUc: null } });
    expect(strip(body)).toEqual(strip(without));
    expect(JSON.stringify(await readSavedPlan(body.planUrl.split('/').pop()))).not.toContain('pastGaps');
    // Not fully shut: the plan's gap is against a live price, the past calls against the 4 pm close.
    for (const state of ['open', 'pre-market', 'after-hours']) {
      fx.state = state;
      expect((await (await get(planGET, path)).json()).pastGaps.stocks.NVDAc).toEqual({ allOpens: all, similar: null });
    }
    // An old price, a thin pool or an unread one: the leg keeps the gap it was skipped for, but it isn't compared.
    fx.state = 'closed-weekend';
    for (const row of [{ cashStale: true }, { depthUsd: 60_000 }, { depthUsd: null }]) {
      fx.row = row;
      const b = await (await get(planGET, path)).json();
      expect(b.plan.legs[0]).toMatchObject({ verdict: 'skip', gapBp: expect.any(Number) });
      expect(b.pastGaps.stocks.NVDAc).toEqual({ allOpens: all, similar: null });
    }
    fx.row = {};
    // Redis failing or hanging costs the plan nothing.
    for (const opens of ['down', 'hangs']) {
      fx.opens = opens;
      const res = await get(planGET, path);
      expect([res.status, (await res.json()).pastGaps]).toEqual([200, null]);
    }
  });
  it('while the market is shut, the explanation ends with what the gap is after hours and how similar gaps ended', async () => {
    const path = '/api/v1/x402/plan?symbols=NVDAc,MUc&budgetUsd=1000';
    fx.state = 'closed-holiday';
    fx.basisBp = -120;
    const open = (gapBp: number, m: number) => ({ call: { ts: 1, gapBp, thinPool: false }, stockMove30Bp: m });
    fx.opens = { at: 7, since: 1, pooled: {}, stocks: { NVDAc: { opens: [open(-100, -254), open(-80, -300), open(-200, -60), open(40, 9)], summary: { all: {} } }, MUc: { opens: [open(-100, -5), open(-90, 5)], summary: { all: {} } } } };
    const refs = (over = {}) => ({ refs: { open: '2026-11-17T14:30:00.000Z', prices: { NVDAc: { usd: 99.33, at: 1, multiplier: 1 }, MUc: { usd: 100.05, at: 1, multiplier: 1 } }, ...over } });
    fx.alerts = refs();
    const none = 'The plan’s gaps are against the last regular close. Not compared with an after-hours price, because there is none to use: NVDAc, MUc; the real stock may have moved after the close, which those gaps don’t show.';
    const unavailable = none.replace('there is none to use', 'those prices weren’t available this time');
    fx.tapeReads = 0;
    const said = async () => (await (await get(planGET, path)).json()).explanation as string;
    const body = await (await get(planGET, path)).json();
    const after = 'The plan’s gaps are against the last regular close, and the real stock has traded since. Against its last after-hours price: NVDAc -0.53%, not -1.20%.';
    // MUc's gap is the same against both prices, so it isn't named there; it has only two similar opens.
    const past = 'After similar gaps in the last 30 days, where the real stock was 30 minutes into the next session, against its close before: NVDAc lower 3 of 3 times (median move -2.54%). A handful of opens, not a forecast. Fewer than three opens after a similar gap in the last 30 days, too few to say anything: MUc.';
    expect(body.explanation.endsWith(` ${after} ${past}`)).toBe(true);
    // The plan's own tape, read once, and never in the answer.
    expect(fx.tapeReads).toBe(1);
    expect(body).not.toHaveProperty('rows');
    // A failed build's old rows aren't compared with the after-hours price.
    fx.tapeError = 'rpc down';
    expect(await said()).toContain(unavailable);
    fx.tapeError = undefined;
    expect(body.plan.legs[0]).toMatchObject({ verdict: 'buy', usd: 500, gapBp: expect.closeTo(-120, 5) });
    // The link keeps the plan's own words.
    const saved = await readSavedPlan(body.planUrl.split('/').pop());
    expect(`${(saved as { explanation: string }).explanation} ${after} ${past}`).toBe(body.explanation);
    // One stock without a price from this shut is named, never left to read as "no difference".
    fx.alerts = refs({ prices: { NVDAc: { usd: 99.33, at: 1, multiplier: 1 } } });
    expect(await said()).toContain('NVDAc -0.53%, not -1.20%. Not compared, because there is none to use: MUc; the real stock may have moved after the close, which that gap doesn’t show.');
    // The night before's prices, an unread or changed multiplier, or no saved prices: none can be compared.
    fx.alerts = refs({ open: '2026-11-16T14:30:00.000Z' });
    expect(await said()).toContain(none);
    fx.alerts = refs();
    for (const row of [{ multiplierRead: false }, { multiplier: 1.02 }]) {
      fx.row = row;
      expect(await said()).toContain(none);
    }
    fx.row = {};
    for (const alerts of [null, 'down', 'hangs']) {
      fx.alerts = alerts;
      const s = await said();
      expect(s.endsWith(` ${unavailable} ${past}`)).toBe(true);
    }
    // Not a buy, or the market isn't fully shut: nothing is added.
    fx.alerts = refs();
    fx.state = 'pre-market';
    expect(await said()).not.toMatch(/similar gaps|after-hours price/);
    fx.state = 'closed-holiday';
    fx.basisBp = 200;
    expect(await said()).not.toMatch(/similar gaps|after-hours price/);
  });
  it('every buy in that text is compared or named: alone, with no history, with none read, or with a tiny gap', async () => {
    fx.state = 'closed-weekend';
    const open = (gapBp: number, m: number) => ({ call: { ts: 1, gapBp, thinPool: false }, stockMove30Bp: m });
    const added = async (sym: string) => {
      const b = await (await get(planGET, `/api/v1/x402/plan?symbols=${sym}&budgetUsd=1000`)).json();
      const own = ((await readSavedPlan(b.planUrl.split('/').pop())) as { explanation: string }).explanation;
      expect(b.explanation.startsWith(own)).toBe(true);
      return b.explanation.slice(own.length).trim();
    };
    const same = { refs: { open: '2026-11-17T14:30:00.000Z', prices: Object.fromEntries(['NVDAc', 'MUc'].map((s) => [s, { usd: 100, at: 1, multiplier: 1 }])) } };
    fx.opens = { at: 7, since: 1, pooled: {}, stocks: { MUc: { opens: [open(-100, -5), open(-90, 5)], summary: { all: {} } } } };
    fx.basisBp = -120;
    fx.alerts = same;
    // Two similar opens, with no other stock beside it.
    expect(await added('MUc')).toBe('Fewer than three opens after a similar gap in the last 30 days, too few to say anything: MUc.');
    // Missing from the day's data (new, or its history unread that day): never "fewer than three".
    expect(await added('NVDAc')).toBe('No past opens to compare with this time: NVDAc.');
    expect(await added('MUc,NVDAc')).toBe('Fewer than three opens after a similar gap in the last 30 days, too few to say anything: MUc. No past opens to compare with this time: NVDAc.');
    fx.opens = null;
    expect(await added('MUc')).toBe('No past opens to compare with this time: MUc.');
    // The same gap against both prices and too small to look for others like it: nothing to say.
    fx.basisBp = 5;
    expect(await added('MUc')).toBe('');
    // The same tiny gap with no after-hours price: still said, never left to read as checked.
    fx.alerts = null;
    expect(await added('MUc')).toMatch(/weren’t available this time: MUc; the real stock may have moved/);
    // Tiny against the close, but the stock moved after hours.
    fx.alerts = { refs: { open: '2026-11-17T14:30:00.000Z', prices: { MUc: { usd: 102, at: 1, multiplier: 1 } } } };
    expect(await added('MUc')).toMatch(/Against its last after-hours price: MUc -1\.91%, not \+0\.05%\.$/);
  });
  it('a plan with no buy, or one that couldn’t be saved, has no link (the plan page instead)', async () => {
    fx.basisBp = 200;
    let body = await (await get(planGET, '/api/v1/x402/plan?symbols=NVDAc&budgetUsd=1000')).json();
    expect(body.plan.legs[0].verdict).toBe('wait');
    expect([body.planUrl, body.buyAt]).toEqual([null, 'https://afterbook.app/plan']);
    fx.basisBp = 10;
    fx.saveFails = true;
    body = await (await get(planGET, '/api/v1/x402/plan?symbols=NVDAc&budgetUsd=1000')).json();
    expect([body.planUrl, body.buyAt]).toEqual([null, 'https://afterbook.app/plan']);
    expect(fx.store.size).toBe(0);
  });
  it('a basket: picks, sizes, a saved link to sign it and its /build page', async () => {
    const body = await (await get(basketGET, '/api/v1/x402/basket?theme=AI+chips&budgetUsd=900&minStocks=3')).json();
    expect(body.brief.picks.map((p: { symbol: string }) => p.symbol).sort()).toEqual(['AMDc', 'MUc', 'NVDAc']);
    expect(body.buyUrl).toMatch(/^https:\/\/afterbook\.app\/plan\/[A-Za-z0-9_-]{16}$/);
    expect(body.buildUrl).toMatch(/^https:\/\/afterbook\.app\/build\/.+/);
    expect(fx.counted).toEqual([expect.objectContaining({ paid: true })]);
  });
  it('no basket is a free 422 (x402 doesn’t settle it): fixed words, no link, nothing saved, not a paid plan', async () => {
    const res = await get(basketGET, '/api/v1/x402/basket?theme=AI+chips&budgetUsd=900&minStocks=4');
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.brief.basket).toBeNull();
    expect(body.brief.shortfall).toMatch(/no basket/);
    expect(body.brief.suggestion).toMatchObject({ minStocks: 3 });
    expect([body.buyUrl, body.buildUrl, body.charged]).toEqual([null, null, false]);
    expect([body.explainedBy, body.fixedBecause]).toEqual(['fixed', 'not-requested']);
    expect(fx.store.size).toBe(0);
    expect(fx.counted).toEqual([expect.objectContaining({ paid: false })]);
  });
  it('the link’s page runs the checks again: what still passes, never over the saved amount', async () => {
    const plan = await (await get(planGET, '/api/v1/x402/plan?symbols=NVDAc,MUc&budgetUsd=1000')).json();
    const saved = (await readSavedPlan(plan.planUrl.split('/').pop()))!;
    let again = await recheckSavedPlan(saved);
    expect(again.buys).toEqual([{ symbol: 'NVDAc', usd: 500 }, { symbol: 'MUc', usd: 500 }]);
    // The gap widened past the limit since: nothing to buy.
    fx.basisBp = 200;
    again = await recheckSavedPlan(saved);
    expect(again.buys).toEqual([]);
    expect(again.legs.map((l) => l.verdict)).toEqual(['wait', 'wait']);

    fx.basisBp = 10;
    const basket = await (await get(basketGET, '/api/v1/x402/basket?theme=AI+chips&budgetUsd=900&minStocks=3')).json();
    const savedBasket = (await readSavedPlan(basket.buyUrl.split('/').pop()))!;
    const passes = await recheckSavedPlan(savedBasket);
    expect(passes.basket).toEqual({ ok: true, usd: basket.brief.investedUsd });
    // Each stock is checked and shown at the exact amount the basket buys, cents included (a card said $99, the list $100, for $99.96).
    const picks = basket.brief.picks as { symbol: string; usd: number }[];
    expect(picks.some((p) => !Number.isInteger(p.usd))).toBe(true);
    for (const p of picks) {
      expect(fallbackBriefExplanation(basket.brief)).toContain(`${p.symbol.replace(/c$/, '')} ${usdExact(p.usd)}`); // the fixed words above the list
      const leg = passes.legs.find((l) => l.symbol === p.symbol)!;
      expect(leg.usd).toBe(p.usd);
      expect(leg.reasons.join(' ')).toContain(`A ${usdExact(p.usd)} buy would cost about`);
    }
    fx.basisBp = 200;
    const no = (await recheckSavedPlan(savedBasket)).basket;
    expect(no?.ok).toBe(false);
  });
  it('the link’s page says the same about the gaps, fresh, and only for what it offers', async () => {
    const open = (gapBp: number, m: number) => ({ call: { ts: 1, gapBp, thinPool: false }, stockMove30Bp: m });
    const down = { opens: [open(-100, -254), open(-80, -300), open(-200, -60)], summary: { all: {} } };
    const plan = await (await get(planGET, '/api/v1/x402/plan?symbols=NVDAc,MUc&budgetUsd=1000')).json();
    const saved = (await readSavedPlan(plan.planUrl.split('/').pop()))!;
    // Made in open hours, opened while the market is shut, with other gaps than when it was made.
    expect((await recheckSavedPlan(saved)).gapNotes).toEqual([]);
    fx.state = 'closed-weekend';
    fx.basisBp = -120;
    fx.opens = { at: 7, since: 1, pooled: {}, stocks: { NVDAc: down, MUc: down } };
    fx.alerts = { refs: { open: '2026-11-17T14:30:00.000Z', prices: { NVDAc: { usd: 99.33, at: 1, multiplier: 1 }, MUc: { usd: 99.33, at: 1, multiplier: 1 } } } };
    fx.tapeReads = 0;
    const again = await recheckSavedPlan(saved);
    expect(fx.tapeReads).toBe(1);
    expect(again).not.toHaveProperty('rows');
    expect(again.buys.map((b) => b.symbol)).toEqual(['NVDAc', 'MUc']);
    expect(again.gapNotes).toEqual([
      'The plan’s gaps are against the last regular close, and the real stock has traded since. Against its last after-hours price: NVDAc -0.53%, not -1.20%; MUc -0.53%, not -1.20%.',
      expect.stringMatching(/^After similar gaps .*: NVDAc lower 3 of 3 times \(median move -2\.54%\); MUc lower 3 of 3 times/),
    ]);
    // Reads that fail or hang are said, and the buys stay.
    for (const v of ['down', 'hangs']) {
      fx.opens = v;
      fx.alerts = v;
      const r = await recheckSavedPlan(saved);
      expect(r.buys).toHaveLength(2);
      expect(r.gapNotes.join(' ')).toMatch(/those prices weren’t available this time: NVDAc, MUc;.*No past opens to compare with this time: NVDAc, MUc\.$/);
    }
    // Nothing offered, nothing said.
    fx.basisBp = 200;
    expect(await recheckSavedPlan(saved)).toMatchObject({ buys: [], gapNotes: [] });
    // A basket: about all of it, or nothing when it isn't offered.
    fx.state = 'open';
    fx.basisBp = 10;
    const basket = await (await get(basketGET, '/api/v1/x402/basket?theme=AI+chips&budgetUsd=900&minStocks=3')).json();
    const savedBasket = (await readSavedPlan(basket.buyUrl.split('/').pop()))!;
    fx.state = 'closed-weekend';
    fx.alerts = null;
    expect((await recheckSavedPlan(savedBasket)).gapNotes[0]).toMatch(/available this time: (\w+, ){2}\w+;/);
    fx.basisBp = 200;
    expect((await recheckSavedPlan(savedBasket)).gapNotes).toEqual([]);
  });
  it('one caller is held to 10 a minute (a 429 isn’t charged)', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await planGET(new NextRequest('https://afterbook.app/api/v1/x402/plan?budget=1', { headers: { 'x-forwarded-for': '10.4.9.9' } }))).status);
    expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });
  it('bad input is a 400 and a failed read a 502 (withX402 doesn’t settle either), and neither is counted', async () => {
    expect((await get(planGET, '/api/v1/x402/plan?budget=1000')).status).toBe(400);
    expect((await get(basketGET, '/api/v1/x402/basket?theme=Crypto&budgetUsd=900')).status).toBe(400);
    fx.fail = true;
    expect((await get(planGET, '/api/v1/x402/plan?budgetUsd=1000')).status).toBe(502);
    expect((await get(basketGET, '/api/v1/x402/basket?budgetUsd=900')).status).toBe(502);
    expect(fx.counted).toEqual([]);
  });
});
