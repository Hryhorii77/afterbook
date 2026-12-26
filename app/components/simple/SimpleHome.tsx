'use client';

import { useAccount } from 'wagmi';
import type { PasskeyName } from '@/lib/wallet/passkeyName';
import { useLang } from '../layout/Lang';
import { StartScreen } from './StartScreen';

// The Simple home page (lib/mode.ts). With no wallet: the start screen. With one: for now only a note; the total, "My
// stocks" and Buy come with plan tasks 8 and 9.
export function SimpleHome({ passkey, region }: { passkey: PasskeyName; region: 'ok' | 'us' | 'unknown' }) {
  const { address } = useAccount();
  const { lang, t } = useLang();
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
