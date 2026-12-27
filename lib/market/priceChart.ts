import { isSplitStep, type PriceSample } from './volatilityMath';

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

/** The samples in today's shares: prices before a stock split are scaled to the new share, or an 8-for-1 split would read
 *  as an 87.5% crash. */
export function acrossSplits(samples: PriceSample[]): PriceSample[] {
  const out = [...samples];
  let scale = 1;
  for (let i = samples.length - 1; i > 0; i--) {
    const step = samples[i].priceUsd / samples[i - 1].priceUsd;
    // The cheap look first: the samples after it are only read for a step the size of a split.
    if (isSplitStep(step) && isSplitStep(step, samples[i].priceUsd, samples.slice(i + 1, i + 13).map((s) => s.priceUsd))) scale *= step >= 1 ? Math.round(step) : 1 / Math.round(1 / step);
    if (scale !== 1) out[i - 1] = { ts: samples[i - 1].ts, priceUsd: samples[i - 1].priceUsd * scale };
  }
  return out;
}

/** The change in percent from `spanMs` ago to the latest sample; null when no sample is near that moment. */
export function changeSince(raw: PriceSample[], now: number, spanMs: number): number | null {
  const samples = acrossSplits(raw);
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

export function chartLines(raw: PriceSample[], now: number): Record<ChartRange, ChartLine> {
  const samples = acrossSplits(raw);
  const line = (days: number): ChartLine => ({
    points: bucket(samples, now - days * DAY_MS, now, CHART_POINTS),
    changePct: changeSince(samples, now, days * DAY_MS),
  });
  return { day: line(CHART_DAYS.day), week: line(CHART_DAYS.week), month: line(CHART_DAYS.month) };
}
