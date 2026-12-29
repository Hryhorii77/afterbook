'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAccount } from 'wagmi';
import { isRestoringWallet, onWalletStatus } from '@/lib/wallet/wagmiConfig';
import type { SimpleRegion } from '@/lib/mode';
import type { TapeResult } from '@/lib/market/tape';
import type { CorporateAction } from '@/lib/stocks/multiplierActions';
import { useLang } from '../layout/Lang';
import { SimpleHistory } from './SimpleHistory';
import { SimpleMarket } from './SimpleMarket';
import { StartScreen } from './StartScreen';

/** False while a wallet may still be coming back: on the server, which can't know, and while wagmi restores a saved
 *  connection. Without this a signed-in person saw the sign-up screen on every load. At most 5 s, so a wallet that never
 *  answers can't leave the page without its buttons. */
function useWalletKnown(): boolean {
  const known = useSyncExternalStore(onWalletStatus, () => !isRestoringWallet(), () => false);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setWaited(true), 5000);
    return () => clearTimeout(id);
  }, []);
  return known || waited;
}

// Every Simple page (lib/mode.ts). With no wallet: the start screen. With one: Home (the total and "My
// stocks"), the list of stocks (`list`), one stock (`symbol`), or the wallet's trades (`history`:
// the dividends and splits they need, null when those couldn't be read).
export function SimpleHome({ region, initialTape, symbol, list = false, history }: { region: SimpleRegion; initialTape: TapeResult; symbol?: string; list?: boolean; history?: readonly CorporateAction[] | null }) {
  const { address } = useAccount();
  const known = useWalletKnown();
  const { lang, t } = useLang();
  if (!address && !known)
    return (
      <main className="simple-start simple-wait" lang={lang}>
        <p className="simple-start-body" role="status">
          {t.simple.loading}
        </p>
      </main>
    );
  if (!address) return <StartScreen region={region} />;
  if (history !== undefined) return <SimpleHistory rows={initialTape.rows} actions={history} />;
  return <SimpleMarket initialTape={initialTape} symbol={symbol} list={list} region={region} />;
}
