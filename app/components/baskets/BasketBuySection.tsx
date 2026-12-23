'use client';

import { useEffect, useState } from 'react';
import type { GeoInfo } from '@/lib/server/geo';
import type { BasketLeg } from '@/lib/build/customBasket';
import { BasketBuyPanel } from './BasketBuyPanel';
import { useBasketRun } from './BasketRun';
import { BasketSellPanel, type SellStock } from './BasketSellPanel';
import { noMarketText } from '@/lib/market/liquidity';
import { EligibilityText } from '../ui/EligibilityText';

// The /build page's Buy / Sell panel behind the same two gates as a stock's Execute panel: the
// fail-closed non-US region check (the swap routes refuse anyone else anyway) and the eligibility box.
export function BasketBuySection({ legs, stocks, geo, emptySymbols }: { legs: BasketLeg[]; stocks: SellStock[]; geo: GeoInfo; /** The legs without a real market: with any, the basket can be sold, not bought. */ emptySymbols: string[] }) {
  const [eligible, setEligible] = useState(false);
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  // While either panel is asking the wallet, the switch and the box are locked: a run must stay on
  // screen until it ends, so what it signs and any stop are always visible.
  const [busy, setBusy] = useState(false);
  // Once the buy panel has been used it stays on screen, whatever its stocks do: it holds the progress and the result
  // (it takes no new buy of a stock without a real market, `emptySymbols`).
  const [buyUsed, setBuyUsed] = useState(false);
  useEffect(() => {
    if (busy && side === 'buy') setBuyUsed(true);
  }, [busy, side]);
  // The picker below is locked for as long, and freed again if this section goes away mid-run (Back, another page).
  const { setRunning, loading } = useBasketRun();
  useEffect(() => {
    setRunning(busy);
    return () => setRunning(false);
  }, [busy, setRunning]);
  const unlocked = geo.nonUs === true && eligible;
  return (
    <>
      <label className="eligibility">
        <input type="checkbox" checked={eligible} onChange={(e) => setEligible(e.target.checked)} disabled={busy} />
        <EligibilityText />
      </label>
      <div className="carry-direction-toggle swap-side-toggle" role="tablist" aria-label="Buy or sell the basket">
        {(['buy', 'sell'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={side === s}
            className={side === s && unlocked ? 'carry-direction-tab carry-direction-tab-active' : 'carry-direction-tab'}
            onClick={() => setSide(s)}
            disabled={!unlocked || busy}
          >
            {s === 'buy' ? 'Buy basket' : 'Sell basket'}
          </button>
        ))}
      </div>
      {/* Both stay mounted once unlocked (hidden, not removed), so a run's progress is never lost. */}
      {geo.nonUs === true && (
        // Another basket is loading and will replace these panels: nothing new can be started in them.
        <div className="basket-panels" inert={loading && !busy} aria-busy={loading && !busy}>
          <div hidden={!unlocked || side !== 'buy'}>
            {emptySymbols.length > 0 && (
              <p className="geo-note">{noMarketText(emptySymbols[0])}. This basket can&apos;t be bought with it: pick another stock below.</p>
            )}
            {(emptySymbols.length === 0 || buyUsed || (busy && side === 'buy')) && (
              <BasketBuyPanel legs={legs} stocks={stocks} onBusy={setBusy} emptySymbols={emptySymbols} />
            )}
          </div>
          <div hidden={!unlocked || side !== 'sell'}>
            <BasketSellPanel stocks={stocks} onBusy={setBusy} />
          </div>
        </div>
      )}
      {unlocked ? null : (
        <p className="geo-note">{geo.nonUs === true ? 'Confirm eligibility to trade.' : geo.us ? 'Not available in the US.' : 'Region could not be detected, so trading is off.'}</p>
      )}
      <p className="geo-note">
        {geo.country ? `Detected region: ${geo.country}. ` : ''}Trades are signed in your own wallet; Afterbook never holds your funds. Each stock is a separate
        KyberSwap swap, checked by the server field by field like a single trade.
      </p>
    </>
  );
}
