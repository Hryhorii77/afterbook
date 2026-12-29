// Shared between server code (e.g. app/api/cron/alerts) and
// app/components/markets/HomeClient.tsx — kept framework-agnostic (no 'use client')
// so server routes can import it without pulling in client-component
// context.
/** A gap in bp as a percent, for the headline figure: -1103 -> "-11.03%", 6.3 -> "+0.06%" (an ASCII minus, like bp()). */
export const bpPct = (n: number | null) => {
  if (n == null) return '—';
  const pct = Math.abs(n / 100).toFixed(2);
  return pct === '0.00' ? '0.00%' : `${n >= 0 ? '+' : '-'}${pct}%`; // never "-0.00%"
};
/** A gap as a card's big figure, in the same form as the sentences under it (owner, 2026-12-02): "+0.04% (3.8 bp)",
 *  "-0.07% (7.0 bp)", "+0.4 bp" under 1 bp, "0.0 bp" when level. */
export const gapFigure = (n: number | null) => (n == null ? '—' : isFlatBp(n) ? '0.0 bp' : `${n >= 0 ? '+' : '-'}${gapSizeText(n)}`);
/** A cost to trade as a figure: the percent the sentences use (three decimals) and the bp, "0.016% (1.6 bp)". */
export const costFigure = (n: number | null) => (n == null ? '—' : `${Number((n / 100).toFixed(3))}% (${n.toFixed(1)} bp)`);
export const bp = (n: number | null) => (n == null ? '—' : isFlatBp(n) ? '0.0 bp' : `${n >= 0 ? '+' : ''}${n.toFixed(1)} bp`);

/** A gap that shows as 0.0 bp has no side: calling it "above", "+0.0 bp" or colouring it green
 *  reads as a move that isn't there (GOOGLc on 2026-11-10 read "0.0 bp above the cash price"). */
export const isFlatBp = (n: number) => Math.abs(n) < 0.05;

/** The colour class for a gap or edge in bp: green above, red below, none when it shows as zero. */
export const bpClass = (n: number | null) => (n == null || isFlatBp(n) ? '' : n > 0 ? 'basis-pos' : 'basis-neg');

/** A gap against an approximate price (Chainlink's at night, lib/market/realPrice.ts): "≈ +0.12%". */
export const aboutPct = (n: number | null) => (n == null ? '—' : `≈ ${bpPct(n)}`);

// Fee-APR window durations range from a fraction of an hour (the getLogs
// cold-start estimate, lib/lp/feeApr.ts) up to several days (the real
// feeGrowthGlobal snapshot delta) — "0.0d" for the former reads as broken,
// so render sub-day windows in hours instead.
export const formatWindow = (days: number) => (days < 1 ? `${(days * 24).toFixed(1)}h` : `${days.toFixed(1)}d`);

export const usd = (n: number | null, digits = 2) =>
  n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });

/** A buy's amount: whole dollars as they are, anything else to the cent, so $99.96 never reads as $99 or $100. */
export const usdExact = (n: number) => usd(n, Number.isInteger(n) ? 0 : 2);

export const usdCompact = (n: number | null) => {
  if (n == null) return '—';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}k`;
  return `$${n.toFixed(0)}`;
};

export function formatDuration(ms: number): string {
  if (ms <= 0) return '0m';
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (days > 0 || hours > 0) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return parts.join(' ');
}

export function formatNextOpen(iso: string): string {
  return (
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso)) + ' ET'
  );
}

/** 285.4 bp -> "2.9%", 24 bp -> "0.24%": a stranger reads percent faster than basis points. */
export function pctOfBp(bpValue: number): string {
  const pct = Math.abs(bpValue) / 100;
  return `${pct.toFixed(pct >= 1 ? 1 : 2)}%`;
}

/** How big a gap is, in words: "2.9% (285.4 bp)", "0.04% (3.8 bp)": always the percent and the bp, like the limits
 *  next to it (owner, 2026-12-02: "3.8 bp" beside "0.07% (7.0 bp)" on one page read as two units). Under 1 bp the
 *  percent would read 0.00%, which looks like a mistake, so those are just "0.3 bp". */
export function gapSizeText(bpValue: number): string {
  const abs = Math.abs(bpValue);
  return abs >= 1 ? `${pctOfBp(bpValue)} (${abs.toFixed(1)} bp)` : `${abs.toFixed(1)} bp`;
}

/** The gap and its side, ready to sit before the reference: "2.9% (285.4 bp) above", "0.3 bp below",
 *  or "level with" when it shows as 0.0 bp. */
export function gapVsText(bpValue: number): string {
  if (isFlatBp(bpValue)) return 'level with';
  return `${gapSizeText(bpValue)} ${bpValue > 0 ? 'above' : 'below'}`;
}

/** gapVsText for an approximate price: "about 0.12% above", with no bp (that would claim an exactness it hasn't). */
export function gapVsAboutText(bpValue: number): string {
  const pct = pctOfBp(bpValue);
  return pct === '0.00%' ? 'about level with' : `about ${pct} ${bpValue > 0 ? 'above' : 'below'}`;
}
