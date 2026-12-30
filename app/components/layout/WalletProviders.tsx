'use client';

import { WagmiProvider } from 'wagmi';
import { RainbowKitProvider, darkTheme, lightTheme } from '@rainbow-me/rainbowkit';
import { useTheme } from './theme';
import { WalletRequest } from './WalletRequest';
import { wagmiConfig } from '@/lib/wallet/wagmiConfig';

// Wallet code (wagmi, RainbowKit, WalletConnect, Coinbase's SDK: about 495 KB compressed, 2026-12-16) loads only where it
// is needed: around every page that trades (app/(wallet)/layout.tsx), and on pages without wallet code around the header's
// button alone once it is tapped or a returning wallet reconnects (WalletIsland). React Query's client is at the root
// (QueryProvider), so wagmi's cache survives moving between the two kinds of page.

// Match this app's own palette (app/styles/tokens.css) rather than RainbowKit's
// default blue/purple — the wallet modal should look like part of Afterbook,
// in whichever theme is active.
const rainbowKitThemes = {
  dark: darkTheme({ accentColor: '#9cd6ff', accentColorForeground: '#111111', borderRadius: 'medium', fontStack: 'system' }),
  light: lightTheme({ accentColor: '#1f4fe0', accentColorForeground: '#ffffff', borderRadius: 'medium', fontStack: 'system' }),
};

export function WalletProviders({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <WagmiProvider config={wagmiConfig}>
      <RainbowKitProvider theme={rainbowKitThemes[theme]} modalSize="compact">
        {children}
        <WalletRequest />
      </RainbowKitProvider>
    </WagmiProvider>
  );
}
