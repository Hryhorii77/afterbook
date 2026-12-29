'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { tileHue } from '@/lib/stocks/symbolStyle';
import { useTokenIcon } from './TokenIcons';

// The token's icon when Coinbase supplies one; otherwise (or if the image
// fails to load) the ticker on a tinted rounded tile. Tint and text colour are
// mixed from the hue and the theme's own variables, so the fallback reads in
// both themes.
// `letter`: what the tile shows instead of the ticker (Simple's Done screen).
// `tickerFirst`: the ticker until the icon has loaded, instead of an empty square (only where the browser draws the tile: in the
// server's HTML the icon would wait for React).
// `iconUrl` overrides the tracked-token lookup (the /stocks directory passes Coinbase's icon for untracked tokens).
export function SymbolTile({ cashTicker, size = 'md', letter, iconUrl, tickerFirst = false }: { cashTicker: string; size?: 'sm' | 'md' | 'lg'; letter?: string; iconUrl?: string | null; tickerFirst?: boolean }) {
  const tracked = useTokenIcon(cashTicker);
  const icon = iconUrl === undefined ? tracked : iconUrl;
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  // An image that failed before React attached onError (server-rendered, then hydrated) never
  // fires it again: catch that case on mount, or the row shows a broken image instead of the tile.
  useEffect(() => {
    const el = img.current;
    if (el && el.complete && el.naturalWidth === 0) setFailed(true);
    if (el && el.complete && el.naturalWidth > 0) setLoaded(true);
  }, [icon]);

  if (icon && !failed) {
    const waiting = tickerFirst && !loaded;
    return (
      <span className={waiting ? `symbol-tile symbol-tile-${size} symbol-tile-wait` : `symbol-icon symbol-icon-${size}`} style={waiting ? ({ '--hue': tileHue(cashTicker) } as CSSProperties) : undefined} aria-hidden="true">
        {waiting && cashTicker}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={img} src={icon} alt="" width={40} height={40} loading={tickerFirst ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer" onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
      </span>
    );
  }
  return (
    <span className={`symbol-tile symbol-tile-${size}`} style={{ '--hue': tileHue(cashTicker) } as CSSProperties} aria-hidden="true">
      {letter ?? cashTicker}
    </span>
  );
}
