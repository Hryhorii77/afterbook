import { WalletProviders } from '@/app/components/layout/WalletProviders';
import { SiteHeader } from '@/app/components/layout/SiteHeader';
import { TickerStrip } from '@/app/components/layout/TickerStrip';
import { SentSwaps } from '@/app/components/swap/SentSwaps';
import { SimpleTabs } from '@/app/components/simple/SimpleTabs';
import { WalletConnectButton } from '@/app/components/layout/WalletConnectButton';

// Pages that trade or read a wallet (/, /markets, every stock page, /borrow, /portfolio, /build, /baskets, /memes, /plan,
// /rules): the wallet providers around the header and the page. Pages that can't trade are in app/(light), without them.
export default function WalletLayout({ children }: { children: React.ReactNode }) {
  return (
    <WalletProviders>
      <SiteHeader wallet={<WalletConnectButton />} />
      <TickerStrip />
      <SentSwaps />
      {children}
      <SimpleTabs />
    </WalletProviders>
  );
}
