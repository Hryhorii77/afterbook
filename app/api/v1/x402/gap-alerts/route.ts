// Off-hours gap alerts for agents (2026-12-22; lib/market/gapAlerts.ts): what passed a gap level while the US market was
// shut, since the caller's last check. Read-only: the alerts come from one key the 5-minute cron writes. Nothing new is a
// 422 with the whole answer, so it isn't charged (only a status under 400 settles, as with a basket that has no basket).
import { NextRequest, NextResponse } from 'next/server';
import { withX402 } from '@x402/next';
import { noMarketText } from '@/lib/market/liquidity';
import { getStock, STOCKS } from '@/lib/stocks/tokens';
import { getSessionInfo, sessionStateAt } from '@/lib/market/marketClock';
import { getOpenGaps, liveRows } from '@/lib/market/openGapsStore';
import { EXTENDED_BAR_MAX_AGE_SEC } from '@/lib/market/tape';
import { getGapAlerts } from '@/lib/market/gapAlertsStore';
import { gapAlertsBehind, gapFromRef, GAP_ALERTS_NOTE, notChecked, parseGapAlerts, selectGapAlerts, sinceShut } from '@/lib/market/gapAlerts';
import { AUTO_PICK_HOLD } from '@/lib/agent/limits';
import { x402Configured, getX402Server, X402_PAYOUT_ADDRESS, X402_NETWORK, X402_PRICE } from '@/lib/server/x402';
import { bazaarListing, x402Route } from '@/lib/server/x402Discovery';
import { withPrecheck } from '@/lib/server/x402Precheck';
import { unknownParam } from '@/lib/server/x402Routes';
import { limitRead } from '@/lib/server/readGuard';

export const revalidate = 0;

const NO_STORE = { 'Cache-Control': 'no-store' };

async function handler(request: NextRequest) {
  const limited = limitRead(request, 'agent-gap-alerts', 'lots');
  if (limited) return limited;
  const { searchParams } = new URL(request.url);
  const bad = unknownParam('gap-alerts', searchParams);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  const q = parseGapAlerts(searchParams, (s) => getStock(s)?.symbol ?? null);
  if (typeof q === 'string') return NextResponse.json({ error: q }, { status: 400 });

  const saved = await getGapAlerts();
  const now = Date.now();
  const alerts = saved ? selectGapAlerts(saved, q, (s) => !!AUTO_PICK_HOLD[s]) : [];
  // Never "nothing new" when the job hasn't run: that would read as a quiet night. Alerts it did save before it stopped
  // are still given, with the time since in notChecked.
  if (!saved || (!alerts.length && gapAlertsBehind(saved, now))) {
    return NextResponse.json({ error: 'gap alerts are not up to date; try again later', charged: false }, { status: 503, headers: NO_STORE });
  }
  const session = getSessionInfo();
  const shut = session.state.startsWith('closed');
  // Only then does an old price prove a stock hasn't traded since the shut: later its first trades are out of the bars'
  // reach, and at the open Yahoo's regular price can still be yesterday's for a moment.
  const earlyPreMarket = session.state === 'pre-market' && sessionStateAt(new Date(now - EXTENDED_BAR_MAX_AGE_SEC * 1000)).startsWith('closed');
  const base = {
    session: { state: session.state, nextOpen: session.nextOpenIso },
    minBp: q.minBp,
    since: q.since,
    // Every alert up to `at` is in this answer and none is later, so the next call starts there. Never the caller's own
    // time: with a fast clock it is past `at`, and an alert saved in between would never be given.
    nextSince: saved.at,
    // The stocks this answer is about: a held one only when named, as with the alerts.
    notChecked: notChecked(saved, q.symbols.length ? q.symbols : STOCKS.map((s) => s.symbol).filter((s) => !AUTO_PICK_HOLD[s]), q.since, now),
    note: GAP_ALERTS_NOTE,
  };
  if (!alerts.length) return NextResponse.json({ ...base, alerts: [], stocks: {}, charged: false }, { status: 422, headers: NO_STORE });

  const [rows, opens] = await Promise.all([liveRows(), getOpenGaps()]);
  const stocks = Object.fromEntries(
    [...new Set(alerts.map((a) => a.symbol))].map((symbol) => {
      const r = rows?.find((x) => x.symbol === symbol);
      const moves = sinceShut(r, saved.refs, now);
      // Shut, or not traded again yet (early pre-market): against the same price as the alerts. The tape's own gap is
      // against the 4 pm close then, and shows every after-hours move of the stock as a gap. A price from before the shut at
      // any other time, like one that couldn't be read, says nothing about now: null.
      const old = !shut && !!moves && !!r && !r.cashStale && r.cashLastUsd != null && r.cashAsOfMs != null && r.cashAsOfMs <= moves.refAt;
      const untraded = old && earlyPreMarket;
      const gap = !r || r.multiplierRead === false ? null : shut ? gapFromRef(r, saved.refs, session.nextOpenIso) : old ? (untraded ? moves.tokenBp : null) : r.basisBp;
      const against = shut || untraded ? 'after-hours' : r?.cashPriceType;
      const gapNow = !r || gap == null ? null : { gapBp: Math.round(gap * 10) / 10, against, stale: shut || untraded ? false : r.cashStale, thinPool: r.thinPool ?? null };
      return [symbol, { now: gapNow, noPriceReason: r?.noMarket ? noMarketText(symbol) : null, sinceShut: moves, past: opens?.stocks[symbol]?.summary ?? null }];
    }),
  );
  return NextResponse.json({ ...base, alerts: alerts.map((a) => ({ ...a, widestBp: a.widestBp ?? null })), stocks }, { headers: NO_STORE });
}

export const GET: (request: NextRequest) => Promise<NextResponse> = x402Configured
  ? withPrecheck('gap-alerts', withX402<unknown>(
      handler,
      x402Route('gap-alerts', {
        ...bazaarListing('gap-alerts'),
        accepts: { scheme: 'exact', price: X402_PRICE, network: X402_NETWORK, payTo: X402_PAYOUT_ADDRESS! },
        description: 'Which tokenized stocks’ Base prices moved far from the real stock while the US market was shut, since your last check: each alert with its gap, the widest it got so far, time and pool depth, the gap now, how far stock and token have each moved since, and how the stock behaved at past opens. Not charged when nothing is new.',
      }),
      getX402Server(),
    ))
  : async () => NextResponse.json({ error: 'x402 tier not configured' }, { status: 503 });
