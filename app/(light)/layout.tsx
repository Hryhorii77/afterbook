import { LightSiteChrome } from '@/app/components/layout/SiteChrome';

// Pages that can't trade (/today, /stocks, /more, /traction, /terms, /agents, /baskets/risks): no wallet code in their
// first load (2026-12-16). Nothing under this folder, nor the header, may import wagmi, RainbowKit or anything that does:
// `npm run check-light-pages` (CI, after the build) fails if wallet code reaches these pages. The header's wallet button
// loads it on a tap, or quietly for a returning wallet once the page is idle (LightWalletButton).
export default function LightLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <LightSiteChrome />
      {children}
    </>
  );
}
