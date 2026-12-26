'use client';

import { useEffect } from 'react';
import { useConnect, useConnectors } from 'wagmi';
import { base } from 'wagmi/chains';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import type { PasskeyName } from '@/lib/wallet/passkeyName';
import { useLang } from '../layout/Lang';

/** Our Base Account connector (lib/wallet/baseAccountWallet.ts), by the id wagmi gives it. */
export const BASE_ACCOUNT_ID = 'baseAccount';

/** The person closed the window or said no. wagmi names only some wordings of that; the rest arrive as the wallet's own
 *  error with the standard code 4001. */
export function isDeclined(error: unknown): boolean {
  const e = error as { name?: string; code?: number } | null;
  return e?.name === 'UserRejectedRequestError' || e?.code === 4001;
}

// The first screen of Simple with no wallet connected (plan task 7). "Create account" opens Base Account's own window
// directly, the same connection as "Base" in the wallet list, which also signs in someone who has one; "I have a wallet"
// opens that list. Nothing here asks for a signature or moves money.
export function StartScreen({ passkey, region }: { passkey: PasskeyName; region: 'ok' | 'us' | 'unknown' }) {
  const connectors = useConnectors();
  const { connect, isPending, error } = useConnect();
  const { openConnectModal } = useConnectModal();
  const baseAccount = connectors.find((c) => c.id === BASE_ACCOUNT_ID);

  // Load Base Account's code before the tap: a window opened long after a tap is blocked, on Safari most of all.
  useEffect(() => {
    baseAccount?.getProvider().catch(() => {});
  }, [baseAccount]);

  return (
    <StartView
      passkey={passkey}
      region={region}
      onCreate={baseAccount ? () => connect({ connector: baseAccount, chainId: base.id }) : undefined}
      onWallet={openConnectModal}
      state={isPending ? 'waiting' : !error ? 'idle' : isDeclined(error) ? 'closed' : 'failed'}
    />
  );
}

export interface StartViewProps {
  passkey: PasskeyName;
  region: 'ok' | 'us' | 'unknown';
  onCreate?: () => void;
  onWallet?: () => void;
  state: 'idle' | 'waiting' | 'closed' | 'failed';
}

// Plain props, so every state can be rendered in a test. While it waits, "Create account" can still be tapped: that brings
// the window back to the front, or opens a new one if the phone closed it without telling the page.
export function StartView({ passkey, region, onCreate, onWallet, state }: StartViewProps) {
  const { lang, t } = useLang();
  const text = t.simple.start;
  return (
    <main className="simple-start" lang={lang}>
      <h1>{text.title}</h1>
      <p className="simple-start-body">{text.body}</p>
      {region !== 'ok' && <p className="geo-note geo-note-blocked">{region === 'us' ? t.home.offUs : t.home.offUnknown}</p>}
      <div className="simple-start-actions">
        <button type="button" className="btn" onClick={onCreate} disabled={!onCreate}>
          {text.create[passkey]}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onWallet} disabled={!onWallet}>
          {text.haveWallet}
        </button>
      </div>
      <p className="geo-note" role="status">
        {state === 'idle' ? text.how : text[state]}
      </p>
      <p className="geo-note">
        {text.risk} {t.home.legal}{' '}
        <a className="emph-link" href="/terms">
          {t.home.terms}
        </a>
      </p>
    </main>
  );
}
