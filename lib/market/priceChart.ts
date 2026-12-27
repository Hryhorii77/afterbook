import type { PriceSample } from './volatilityMath';

// Price lines from the stored onchain samples (one per 5 minutes, 30 days): the tape's trend column and Simple's chart.
// Pure.

const DAY_MS = 24 * 60 * 60_000;
/** A change is only reported when a sample exists within this distance of the start, so a sparse gap never turns into a
 *  made-up number. */
const REF_TOLERANCE_MS = 3 * 60 * 60_000;

// Put a series on the time axis [start, end] as n evenly spaced slots,
// taking the last sample at or before each slot's end. A slot before the symbol's
// first sample is null (not stretched or invented), so a token with one day of
// history draws only the last sliver of a 15-day chart instead of masquerading as one.
export function bucket(samples: PriceSample[], start: number, end: number, n: number): (number | null)[] {
  const span = end - start || 1;
  const out: (number | null)[] = [];
  let i = -1;
  for (let k = 1; k <= n; k++) {
    const slotEnd = start + (span * k) / n;
    while (i + 1 < samples.length && samples[i + 1].ts <= slotEnd) i++;
    out.push(i >= 0 ? samples[i].priceUsd : null);
  }
  return out;
}

/** The change in percent from `spanMs` ago to the latest sample; null when no sample is near that moment. */
export function changeSince(samples: PriceSample[], now: number, spanMs: number): number | null {
  const latest = samples[samples.length - 1];
  const at = now - spanMs;
  const ref = samples.reduce<PriceSample | null>((best, p) => (best && Math.abs(best.ts - at) <= Math.abs(p.ts - at) ? best : p), null);
  return latest && ref && Math.abs(ref.ts - at) <= REF_TOLERANCE_MS ? (latest.priceUsd / ref.priceUsd - 1) * 100 : null;
}

export const CHART_DAYS = { day: 1, week: 7, month: 30 } as const;
export type ChartRange = keyof typeof CHART_DAYS;
export interface ChartLine {
  points: (number | null)[];
  changePct: number | null;
}
const CHART_POINTS = 96;

export function chartLines(samples: PriceSample[], now: number): Record<ChartRange, ChartLine> {
  const line = (days: number): ChartLine => ({
    points: bucket(samples, now - days * DAY_MS, now, CHART_POINTS),
    changePct: changeSince(samples, now, days * DAY_MS),
  });
  return { day: line(CHART_DAYS.day), week: line(CHART_DAYS.week), month: line(CHART_DAYS.month) };
}
