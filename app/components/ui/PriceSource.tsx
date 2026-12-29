'use client';

// "Where is this price from?" (2026-12-29): which source the real stock's price came from and when, under the price check
// in Simple and beside the gaps in Pro. Closed until asked for; its body is drawn only once opened, so its times, which are
// in the reader's own time zone, never differ between the server and the browser.
import { useState } from 'react';
import type { TapeRow } from '@/lib/market/tape';
import { sourcesDiffer } from '@/lib/market/realPrice';
import { stockReference } from '@/lib/market/stockReference';
import { en, type Strings } from '@/lib/i18n/en';
import type { Lang } from '@/lib/i18n/lang';

const DAY_MS = 24 * 60 * 60 * 1000;

function timeText(ms: number, lang: Lang): string {
  const old = Date.now() - ms > DAY_MS / 2;
  return new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-GB', { ...(old ? { weekday: 'short' as const } : {}), hour: '2-digit', minute: '2-digit' }).format(ms);
}

/** One row: its own source and time. Several (a table): the words for all of them, then each stock's source and time.
 *  `text` and `lang` default to English, for the pages that aren't translated. */
export function PriceSource({ rows, state, text = en.priceSource, lang = 'en' }: { rows: TapeRow[]; state: string; text?: Strings['priceSource']; lang?: Lang }) {
  const [open, setOpen] = useState(false);
  const shown = rows.flatMap((r) => {
    const { usd, kind, asOfMs } = stockReference(r, state);
    return usd == null ? [] : [{ ticker: r.cashTicker, night: kind === 'overnight', checked: !!r.chainlink, differ: sourcesDiffer(r, state), asOfMs }];
  });
  if (!shown.length) return null;
  const night = shown.some((r) => r.night);
  const yahoo = shown.filter((r) => !r.night);
  const from = (r: (typeof shown)[number]) => (r.night ? 'Chainlink' : r.checked ? 'Yahoo + Chainlink' : 'Yahoo');
  const differ = shown.filter((r) => r.differ).map((r) => r.ticker);
  const [only] = shown;
  return (
    <details className="price-source" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{text.title}</summary>
      {open && (
        <div>
          {yahoo.length > 0 && <p>{yahoo.some((r) => r.checked) ? text.checked : text.yahoo}</p>}
          {night && <p>{yahoo.length > 0 ? text.nightSome : text.night}</p>}
          {differ.length > 0 && <p>{text.differ(differ.join(', '))}</p>}
          {shown.length === 1
            ? only.asOfMs != null && <p>{text.time(timeText(only.asOfMs, lang))}</p>
            : <p>{text.each} {shown.map((r) => `${r.ticker}: ${from(r)}${r.asOfMs != null ? `, ${timeText(r.asOfMs, lang)}` : ''}`).join('; ')}.</p>}
        </div>
      )}
    </details>
  );
}
