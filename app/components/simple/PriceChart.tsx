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

/** One stock's stored price lines, read again every 5 minutes (as often as they change); null while unread. */
export function useChartLines(symbol: string): Record<ChartRange, ChartLine> | null {
  const [got, setGot] = useState<{ symbol: string; lines: Record<ChartRange, ChartLine> } | null>(null);
  useEffect(() => {
    let off = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/price-chart?symbol=${symbol}`);
        if (!res.ok) return;
        const json = await res.json();
        if (!off && json.lines) setGot({ symbol, lines: json.lines });
      } catch {
        // keep the last line
      }
    };
    void load();
    const id = setInterval(load, 5 * 60_000);
    return () => {
      off = true;
      clearInterval(id);
    };
  }, [symbol]);
  return got?.symbol === symbol ? got.lines : null;
}

/** The price line for a day, a week or a month, ending at the price on screen. */
export function PriceChart({ line, loading, range, onRange, name, live }: { line: ChartLine | undefined; loading: boolean; range: ChartRange; onRange: (r: ChartRange) => void; name: string; live: number | null }) {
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
        <p className="simple-chart-empty">{loading ? text.loading : text.noChart}</p>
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
