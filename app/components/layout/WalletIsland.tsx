'use client';

import { useEffect, useRef } from 'react';
import { useAccount } from 'wagmi';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { WalletProviders } from './WalletProviders';
import { WalletConnectButton } from './WalletConnectButton';

// The header's real wallet button with its own wallet providers, for pages without wallet code. Loaded by
// LightWalletButton only when needed (a tap, or a returning wallet once the page is idle), never in the page's first load.
export default function WalletIsland({ openOnLoad }: { openOnLoad: boolean }) {
  return (
    <WalletProviders>
      <Island openOnLoad={openOnLoad} />
    </WalletProviders>
  );
}

function Island({ openOnLoad }: { openOnLoad: boolean }) {
  const { status } = useAccount();
  const { openConnectModal } = useConnectModal();
  const opened = useRef(false);
  // The tap that loaded this asked for the wallet list: open it once, when the modal is ready and wagmi has finished
  // looking for a saved connection (a reconnected wallet needs no list).
  useEffect(() => {
    if (!openOnLoad || opened.current || status === 'reconnecting' || status === 'connecting') return;
    if (status === 'connected') {
      opened.current = true;
      return;
    }
    if (openConnectModal) {
      opened.current = true;
      openConnectModal();
    }
  }, [openOnLoad, status, openConnectModal]);
  return <WalletConnectButton />;
}
