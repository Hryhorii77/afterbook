'use client';

// The Markets page (/markets and every /<SYMBOL> page): the hero with the active stock's gap, the
// gap history, the tape, the trade calculator and Execute. This file owns the page state (the
// active stock, the calculator size, the eligibility box) and the data; each section is its own
// component in ./markets/.
import { useEffect, useMemo, useRef, useState } from 'react';
import { STOCKS, getStock, poolVenue } from '@/lib/stocks/tokens';
import type { TapeResult } from '@/lib/market/tape';
import { isLiquid, TAPE_MAIN_DEPTH_USD } from '@/lib/market/liquidity';
import type { GeoInfo } from '@/lib/server/geo';
import { bp, usdCompact } from '@/lib/format';
import { Sparkline } from './Sparkline';
import { useLotQuote, useNow, useSymbolData, useTapePoll, useTrend } from './useMarketData';
import { MarketsHero } from './MarketsHero';
import { TapeSection } from './TapeSection';
import { LotLab } from './LotLab';
import { ExecuteSection } from './ExecuteSection';
import { MarketsFooter } from './MarketsFooter';
import { CorporateActionsPanel } from './CorporateActionsPanel';
import type { CorporateAction } from '@/lib/stocks/multiplierActions';

function formatLogTime(ts: number): string {
  return (
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(new Date(ts)) +
    ' ET'
  );
}

interface HomeClientProps {
  initialTape: TapeResult;
  /** The server's clock when it rendered the page, for the tape's "updated … ago". */
  renderedAt: number;
  initialGeo: GeoInfo;
  initialSymbol?: string;
  /** A stock's own page (/NVDAc): the heading names that stock. /markets also passes initialSymbol, but keeps its own heading. */
  stockPage?: boolean;
  /** A buy amount the page's link asked for (lib/swap/prefill.ts, already checked): it fills the amount, nothing else. */
  initialUsdc?: number | null;
  /** Dividends and splits of every tracked token (lib/stocks/multiplierHistory.ts); scanned false hides the panel. */
  corporateActions?: { actions: CorporateAction[]; scanned: boolean };
}

export default function HomeClient({ initialTape, renderedAt, initialGeo, initialSymbol, corporateActions, stockPage = false, initialUsdc = null }: HomeClientProps) {
  const { tape, refreshFailed, eventLog } = useTapePoll(initialTape);
  const trend = useTrend();
  const now = useNow();
  const [geo] = useState<GeoInfo>(initialGeo);
  const [eligibleChecked, setEligibleChecked] = useState(false);
  const [symbol, setSymbol] = useState(initialSymbol ?? STOCKS[0].symbol);
  const pageStock = stockPage && initialSymbol ? getStock(initialSymbol) : undefined;
  const [usdcInput, setUsdcInput] = useState(initialUsdc != null ? String(initialUsdc) : '2500');

  const cashClosedAsOfMs =
    tape.session.state !== 'open' ? Math.max(0, ...tape.rows.map((r) => r.closeAsOfMs ?? 0)) : 0;
  const { quote, quoteError } = useLotQuote(symbol, usdcInput);
  const { history, depth, priceHistory, earningsStats, basisStats, openSnap } = useSymbolData(symbol, cashClosedAsOfMs);

  // A link to #execute (a prefilled one above all: its note says where the amount came from) lands on Execute at first
  // paint, then the live quote and its curve load above it and push it ~550px down on a phone (review of #246). Once the
  // first quote has painted, scroll there again, unless the person has already scrolled, touched or typed: one shot.
  const landed = useRef(false);
  const userMoved = useRef(false);
  useEffect(() => {
    const moved = () => (userMoved.current = true);
    const opts = { passive: true, once: true } as const;
    window.addEventListener('wheel', moved, opts);
    window.addEventListener('touchstart', moved, opts);
    window.addEventListener('keydown', moved, opts);
    return () => {
      window.removeEventListener('wheel', moved);
      window.removeEventListener('touchstart', moved);
      window.removeEventListener('keydown', moved);
    };
  }, []);
  useEffect(() => {
    if (landed.current || !quote || window.location.hash !== '#execute') return;
    landed.current = true;
    // A short wait after the quote arrives, so it and the curve above it have laid out first.
    const t = setTimeout(() => {
      if (!userMoved.current) document.getElementById('execute')?.scrollIntoView({ block: 'start' });
    }, 300);
    return () => clearTimeout(t);
  }, [quote]);

  const unlocked = geo.nonUs === true && eligibleChecked;
  const activeStock = STOCKS.find((s) => s.symbol === symbol)!;
  const activeRow = tape.rows.find((r) => r.symbol === symbol);

  // Plain history API, not next/navigation's router.replace() — /[symbol]
  // is backed by an async Server Component (app/(wallet)/[symbol]/page.tsx) that
  // re-fetches getTape()/getGeoInfo() on every navigation. router.replace()
  // was triggering that full server round-trip on every single symbol
  // click even though this component already has everything it needs
  // client-side, and its arrival raced the scrollIntoView call below —
  // depending on network timing that produced anything from no scroll at
  // all, to a layout shift mid-scroll from the freshly-streamed data. A
  // plain URL update has no data fetch to race.
  const setSymbolAndUrl = (sym: string) => {
    setSymbol(sym);
    window.history.replaceState(null, '', `/${sym}`);
  };

  const selectSymbol = (sym: string) => {
    setSymbolAndUrl(sym);
    document.getElementById('lot-lab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Real, deep pools vs freshly-listed thin ones don't belong at the same
  // visual rank — a $10k pool's basis swings hundreds of bp on noise alone
  // and reads as "the tape is broken" next to NVDAc's single-digit bp.
  // The tape's two lists: main (pool at least TAPE_MAIN_DEPTH_USD) and smaller pools behind a toggle.
  const { liquidRows, thinRows } = useMemo(() => {
    const main = tape.rows.filter((r) => (r.depthUsd ?? 0) >= TAPE_MAIN_DEPTH_USD);
    return { liquidRows: main, thinRows: tape.rows.filter((r) => !main.includes(r)) };
  }, [tape.rows]);

  return (
    <main>
      {/* A stock's own page (/NVDAc) leads with that stock (2026-11-26); /markets keeps the general heading. The
          heading stays on the page's stock even when another row on the tape is picked. */}
      {pageStock ? (
        <header className="home-intro">
          <h1>
            {pageStock.name} ({pageStock.cashTicker}) on Base
          </h1>
          <p>
            {pageStock.symbol} is Coinbase&apos;s token for {pageStock.cashTicker}, trading around the clock on {poolVenue(pageStock)}. See how far it is
            from the real {pageStock.fund ? 'fund' : 'stock'}&apos;s price and how much is really in its pool, then trade from your own wallet.
          </p>
        </header>
      ) : (
        <header className="home-intro">
          <h1>Stock prices on Base 24/7 next to the real market</h1>
          <p>
            Coinbase&apos;s stock tokens trade around the clock on Aero. See how far each one is from its real stock price
            and how much is really in its pool, then trade from your own wallet.
          </p>
        </header>
      )}

      <MarketsHero
        tape={tape}
        symbol={symbol}
        activeRow={activeRow}
        activeStock={activeStock}
        liquidRows={liquidRows}
        thinRows={thinRows}
        setSymbolAndUrl={setSymbolAndUrl}
      />

      {activeRow && !activeRow.noMarket && !isLiquid(activeRow) && (
        <div className="thin-chip">thin book · {usdCompact(activeRow.depthUsd)} depth</div>
      )}

      {/* Hidden until there is something to draw: an empty "not enough history" panel read as broken. */}
      {!activeRow?.noMarket && (history.length >= 2 || basisStats || openSnap) && (
      <section className="panel">
        <h2>Basis since close · {activeStock.symbol}</h2>
        {history.length >= 2 && <Sparkline samples={history} />}
        {basisStats && (
          <p className="geo-note">
            Last 30 days (market closed): avg {bp(basisStats.meanBp)}, max {bp(basisStats.maxAbsBp)}, {basisStats.count}{' '}
            samples.
          </p>
        )}
        {openSnap && (
          <p className="geo-note">
            At 9:30 ET open, basis moved toward $0 within 30 min in {openSnap.revertedPct30.toFixed(0)}% of the last{' '}
            {openSnap.days30} sessions
            {openSnap.days90 > 0 && ` (${openSnap.revertedPct90.toFixed(0)}% within 90 min, ${openSnap.days90} sessions)`}.
          </p>
        )}
      </section>
      )}

      {corporateActions && <CorporateActionsPanel stock={activeStock} actions={corporateActions.actions} scanned={corporateActions.scanned} />}

      <TapeSection
        tape={tape}
        refreshFailed={refreshFailed}
        trend={trend}
        liquidRows={liquidRows}
        thinRows={thinRows}
        symbol={symbol}
        selectSymbol={selectSymbol}
        renderedAt={renderedAt}
      />

      {eventLog.length > 0 && (
        <section className="panel">
          <h2>Log</h2>
          <ul className="event-log">
            {eventLog.map((entry) => (
              <li key={entry.ts}>
                <span className="event-log-time">{formatLogTime(entry.ts)}</span> {entry.text}
              </li>
            ))}
          </ul>
        </section>
      )}

      <LotLab
        tape={tape}
        symbol={symbol}
        setSymbolAndUrl={setSymbolAndUrl}
        activeRow={activeRow}
        activeStock={activeStock}
        liquidRows={liquidRows}
        thinRows={thinRows}
        usdcInput={usdcInput}
        setUsdcInput={setUsdcInput}
        quote={quote}
        quoteError={quoteError}
        depth={depth}
        priceHistory={priceHistory}
        earningsStats={earningsStats}
        now={now}
        unlocked={unlocked}
      />

      <ExecuteSection
        symbol={symbol}
        activeStock={activeStock}
        activeRow={activeRow}
        quote={quote}
        depth={depth}
        geo={geo}
        eligibleChecked={eligibleChecked}
        setEligibleChecked={setEligibleChecked}
        unlocked={unlocked}
        hasCorporateActions={!!corporateActions?.scanned && corporateActions.actions.some((a) => a.symbol === symbol)}
        // The note shows while the amount on screen is still the link's (not tied to a quote arriving).
        linkUsdc={initialUsdc != null && symbol === initialSymbol && Number(usdcInput) === initialUsdc ? initialUsdc : null}
      />

      <MarketsFooter activeStock={activeStock} />
    </main>
  );
}
