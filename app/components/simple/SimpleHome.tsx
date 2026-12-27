'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAccount } from 'wagmi';
import { isRestoringWallet, onWalletStatus } from '@/lib/wallet/wagmiConfig';
import type { PasskeyName } from '@/lib/wallet/passkeyName';
import type { SimpleRegion } from '@/lib/mode';
import type { TapeResult } from '@/lib/market/tape';
import { useLang } from '../layout/Lang';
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

// Every Simple page (lib/mode.ts). With no wallet: the start screen. With one: the stocks, `symbol` open. The total and
// "My stocks" come with plan task 9.
export function SimpleHome({ passkey, region, initialTape, symbol }: { passkey: PasskeyName; region: SimpleRegion; initialTape: TapeResult; symbol?: string }) {
  const { address } = useAccount();
  const known = useWalletKnown();
  const { lang, t } = useLang();
  if (!address && !known)
    return (
      <main className="simple-start" lang={lang}>
        <p className="simple-start-body" role="status">
          {t.simple.loading}
        </p>
      </main>
    );
  if (!address) return <StartScreen passkey={passkey} region={region} />;
  return <SimpleMarket initialTape={initialTape} symbol={symbol} region={region} passkey={passkey} />;
}
