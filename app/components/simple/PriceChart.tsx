'use client';

import { useEffect, useState } from 'react';
import type { ChartLine, ChartRange } from '@/lib/market/priceChart';
import { useLang } from '../layout/Lang';

const RANGES: ChartRange[] = ['day', 'week', 'month'];
const W = 560;
const H = 220;
const PAD = 8;

export const signedPct = (n: number) => (Math.abs(n) < 0.05 ? '0.0%' : `${n > 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}%`);
export const moveClass = (n: number) => (Math.abs(n) < 0.05 ? undefined : n > 0 ? 'basis-pos' : 'basis-neg');

type Lines = Record<ChartRange, ChartLine>;

/** One stock's stored price lines, read again every 5 minutes (as often as they change), or after 15 seconds while there
 *  is none yet. `failed`: the first read hasn't worked so far. Null `symbol`: nothing to read. */
export function useChartLines(symbol: string | null): { lines: Lines | null; failed: boolean } {
  const [got, setGot] = useState<{ symbol: string; lines: Lines | null } | null>(null);
  useEffect(() => {
    if (!symbol) return;
    let off = false;
    let timer: ReturnType<typeof setTimeout>;
    let have = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/price-chart?symbol=${symbol}`);
        const json = res.ok ? await res.json() : null;
        if (off) return;
        if (json?.lines) {
          have = true;
          setGot({ symbol, lines: json.lines });
        } else if (!have) setGot({ symbol, lines: null });
      } catch {
        // A line already drawn stays.
        if (!off && !have) setGot({ symbol, lines: null });
      }
      if (!off) timer = setTimeout(load, have ? 5 * 60_000 : 15_000);
    };
    void load();
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [symbol]);
  const mine = got?.symbol === symbol ? got : null;
  return { lines: mine?.lines ?? null, failed: !!mine && !mine.lines };
}

/** The price line for a day, a week or a month, ending at the price on screen. */
export function PriceChart({ line, failed, range, onRange, name, live }: { line: ChartLine | undefined; failed: boolean; range: ChartRange; onRange: (r: ChartRange) => void; name: string; live: number | null }) {
  const { t } = useLang();
  const text = t.simple;
  const points = [...(line?.points ?? []), live].map((p, i) => ({ p, i })).filter((x): x is { p: number; i: number } => x.p != null);
  const last = line?.points.length ?? 1;
  const low = Math.min(...points.map((x) => x.p));
  const high = Math.max(...points.map((x) => x.p));
  const y = (p: number) => PAD + (1 - (high === low ? 0.5 : (p - low) / (high - low))) * (H - 2 * PAD);
  const d = points.map((x, k) => `${k ? 'L' : 'M'}${((x.i / last) * W).toFixed(1)} ${y(x.p).toFixed(1)}`).join(' ');
  return (
    <div className="simple-chart">
      {points.length > 2 ? (
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${text.chart(name)}, ${text.range[range]}${line?.changePct != null ? `: ${signedPct(line.changePct)}` : ''}`}>
          <path d={d} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
      ) : (
        <p className="simple-chart-empty">{failed ? text.chartFailed : line ? text.noChart : text.loading}</p>
      )}
      <div className="simple-ranges" role="group" aria-label={text.rangeLabel}>
        {RANGES.map((r) => (
          <button key={r} type="button" className={`preset-btn${r === range ? ' preset-btn-active' : ''}`} aria-pressed={r === range} onClick={() => onRange(r)}>
            {text.range[r]}
          </button>
        ))}
      </div>
    </div>
  );
}
