import { SiteHeader } from './SiteHeader';
import { TickerStrip } from './TickerStrip';
import { LightWalletButton } from './LightWalletButton';

// Header and ticker for pages without wallet code: app/(light)'s layout, and the error and not-found pages, which sit
// outside both route groups. Pages that trade use app/(wallet)/layout.tsx, with the real wallet button.
export function LightSiteChrome() {
  return (
    <>
      <SiteHeader wallet={<LightWalletButton />} prefetch={false} />
      <TickerStrip />
    </>
  );
}
