'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { ConnectPill } from './ConnectPill';

// The header's wallet button on pages without wallet code (app/(light)): the plain "Connect wallet" pill until the wallet
// code is needed. A tap loads it and opens the wallet list; a wallet that was connected before is reconnected quietly once
// the page is idle, so its address still shows, without slowing the page's first paint.
const WalletIsland = dynamic(() => import('./WalletIsland'), { ssr: false, loading: () => <ConnectPill /> });

/** wagmi saves the current connection in localStorage ('wagmi.store'); read without loading wagmi. */
export function hadWalletConnection(storage: Pick<Storage, 'getItem'> | undefined): boolean {
  try {
    const raw = storage?.getItem('wagmi.store');
    if (!raw) return false;
    const current = (JSON.parse(raw) as { state?: { current?: unknown } })?.state?.current;
    return typeof current === 'string' && current.length > 0;
  } catch {
    return false;
  }
}

export function LightWalletButton() {
  const [load, setLoad] = useState<null | 'quiet' | 'open'>(null);
  useEffect(() => {
    if (!hadWalletConnection(typeof window === 'undefined' ? undefined : window.localStorage)) return;
    const quiet = () => setLoad((l) => l ?? 'quiet');
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(quiet, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(quiet, 2000);
    return () => clearTimeout(id);
  }, []);
  if (!load) return <ConnectPill onConnect={() => setLoad('open')} />;
  return <WalletIsland openOnLoad={load === 'open'} />;
}
