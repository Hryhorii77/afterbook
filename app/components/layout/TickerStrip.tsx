'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { TapeRow } from '@/lib/market/tape';
import { shownRow, type ShownRow } from '@/lib/market/realPrice';
import { bp, pctOfBp, usd } from '@/lib/format';
import { SymbolTile } from '../ui/SymbolTile';
import { useMode } from './Mode';

const POLL_MS = 30_000;
/** The strip's speed. One loop used to take a fixed 60 s, so every stock added made it faster (about 100 px/s with
 *  40 stocks, "blurry", a user, 2026-12-14); now a longer list makes a longer loop at the same speed. */
const PX_PER_SEC = 28;

// Slow marquee of every tracked name: on-chain price and the live basis.
// Reads the same cached /api/tape the page uses. The strip reserves its height
// before data arrives, so nothing shifts when it fills in.
export function TickerStrip() {
  // Pro only: Simple shows no gaps in bp, and doesn't load the tape for them.
  return useMode().shown === 'pro' ? <Ticker /> : null;
}

function Ticker() {
  const [rows, setRows] = useState<ShownRow[] | null>(null);
  // After a click the strip must run again even if the pointer is still over it
  // (until the pointer leaves), so a tap never leaves it frozen.
  const [resumed, setResumed] = useState(false);
  const pathname = usePathname();
  const trackRef = useRef<HTMLDivElement>(null);
  // The track renders only once some row has a price; measure it then.
  const shown = (rows ?? []).some((r) => r.onchainMidUsd != null);
  // One loop's duration from the width of one copy of the list. A new duration does not keep the strip's place: the
  // browser keeps the time since the animation started and recomputes the position from it, so after a few minutes
  // even a 1 s change jumps the strip to an unrelated point. So it changes only when the length is over 5% off: right
  // after load (the 60 s placeholder; little time has passed, so the jump is invisible) and when stocks are added or
  // removed. Price refreshes, which move the width by a few pixels, never change it (review of #299).
  const [loopS, setLoopS] = useState<number | null>(null);
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => {
      const s = Math.round(el.scrollWidth / 2 / PX_PER_SEC);
      if (s > 0) setLoopS((prev) => (prev && Math.abs(s - prev) / prev < 0.05 ? prev : s));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown]);

  useEffect(() => {
    let off = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch('/api/tape', { cache: 'no-store' });
        if (!res.ok) return;
        const tape = (await res.json()) as { rows?: TapeRow[]; session?: { state: string } };
        if (!off && Array.isArray(tape.rows)) setRows(tape.rows.map((r) => shownRow(r, tape.session?.state ?? '')));
      } catch {
        // Keep showing the last good reading.
      }
    };
    void load();
    const id = setInterval(load, POLL_MS);
    return () => {
      off = true;
      clearInterval(id);
    };
  }, []);

  const items = (rows ?? []).filter((r) => r.onchainMidUsd != null);
  // Each item opens that stock's page. The second copy (which makes the marquee
  // loop seamlessly) is hidden from assistive tech and the tab order, so
  // keyboard users meet each stock once.
  const renderItems = (hidden: boolean) =>
    items.map((r) => {
      const up = (r.basisBp ?? 0) >= 0;
      const here = pathname.toLowerCase() === `/${r.symbol}`.toLowerCase();
      return (
        <Link
          href={`/${r.symbol}`}
          prefetch={false}
          className={`ticker-item${here ? ' ticker-item-here' : ''}`}
          key={(hidden ? 'b-' : 'a-') + r.symbol}
          aria-hidden={hidden || undefined}
          tabIndex={hidden ? -1 : undefined}
          aria-current={here && !hidden ? 'page' : undefined}
          onClick={(e) => {
            setResumed(true);
            // A clicked link keeps keyboard focus; release it so nothing stays "active".
            e.currentTarget.blur();
          }}
          aria-label={hidden ? undefined : `${r.symbol}, ${usd(r.onchainMidUsd)}, open stock page`}
        >
          <SymbolTile cashTicker={r.cashTicker} size="sm" />
          <span className="ticker-symbol">{r.symbol}</span>
          <span className="ticker-price">{usd(r.onchainMidUsd)}</span>
          {r.basisBp != null && (
            <span className={`ticker-change ${up ? 'basis-pos' : 'basis-neg'}`}>
              {up ? '▲' : '▼'} {r.night ? `≈ ${pctOfBp(r.basisBp)}` : bp(Math.abs(r.basisBp)).replace('+', '')}
            </span>
          )}
        </Link>
      );
    });

  return (
    <div className={`ticker${resumed ? ' ticker-resumed' : ''}`} aria-label="Live prices" onMouseLeave={() => setResumed(false)}>
      {items.length > 0 && (
        <div className="ticker-track" ref={trackRef} style={loopS ? { animationDuration: `${loopS}s` } : undefined}>
          {renderItems(false)}
          {renderItems(true)}
        </div>
      )}
    </div>
  );
}
