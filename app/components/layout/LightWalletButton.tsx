'use client';

import { useEffect, useState, type ComponentType } from 'react';
import { hadWalletConnection } from '@/lib/wallet/savedConnection';
import { ConnectPill } from './ConnectPill';

// The header's wallet button on pages without wallet code (app/(light)): the plain "Connect wallet" pill until the wallet
// code is needed. A tap loads it and opens the wallet list; a wallet that was connected before is reconnected quietly
// after the page's load event, once the browser is idle, so its address still shows without slowing the page's load.
// While the island downloads, a tapped pill says "Opening…"; a quiet load shows the plain pill. If the download fails,
// the plain pill comes back, so a tap can try again.
type Island = ComponentType<{ openOnLoad: boolean }>;

/** Runs `fn` once the page's load event has fired and the browser is idle (at most 4 s after load). */
function afterLoadWhenIdle(fn: () => void): () => void {
  let cancel = () => {};
  const idle = () => {
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(fn, { timeout: 4000 });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = setTimeout(fn, 1000);
      cancel = () => clearTimeout(id);
    }
  };
  if (document.readyState === 'complete') idle();
  else {
    window.addEventListener('load', idle, { once: true });
    cancel = () => window.removeEventListener('load', idle);
  }
  return () => cancel();
}

export function LightWalletButton() {
  const [load, setLoad] = useState<null | 'quiet' | 'open'>(null);
  useEffect(() => {
    if (!hadWalletConnection(typeof window === 'undefined' ? undefined : window.localStorage)) return;
    return afterLoadWhenIdle(() => setLoad((l) => l ?? 'quiet'));
  }, []);
  const [Island, setIsland] = useState<Island | null>(null);
  useEffect(() => {
    if (!load || Island) return;
    let off = false;
    import('./WalletIsland').then(
      (m) => !off && setIsland(() => m.default),
      () => !off && setLoad(null),
    );
    return () => {
      off = true;
    };
  }, [load, Island]);
  if (!load) return <ConnectPill onConnect={() => setLoad('open')} />;
  if (!Island) return <ConnectPill loading={load === 'open'} />;
  return <Island openOnLoad={load === 'open'} />;
}
