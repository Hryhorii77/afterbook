'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAccount } from 'wagmi';
import { isRestoringWallet, onWalletStatus } from '@/lib/wallet/wagmiConfig';
import type { PasskeyName } from '@/lib/wallet/passkeyName';
import { useLang } from '../layout/Lang';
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

// The Simple home page (lib/mode.ts). With no wallet: the start screen. With one: for now only a note; the total, "My
// stocks" and Buy come with plan tasks 8 and 9.
export function SimpleHome({ passkey, region }: { passkey: PasskeyName; region: 'ok' | 'us' | 'unknown' }) {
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
  return (
    <main className="simple-start" lang={lang}>
      <h1>{t.simple.title}</h1>
      {/* Where trading is off, "everything works in Pro" would be false. */}
      {region === 'ok' ? (
        <p className="simple-start-body">{t.simple.body}</p>
      ) : (
        <p className="geo-note geo-note-blocked">{region === 'us' ? t.home.offUs : t.home.offUnknown}</p>
      )}
      <p className="geo-note">
        {t.home.legal}{' '}
        <a className="emph-link" href="/terms">
          {t.home.terms}
        </a>
      </p>
    </main>
  );
}
