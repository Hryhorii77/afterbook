import type { Metadata, Viewport } from 'next';
import { Manrope } from 'next/font/google';
import { cookies, headers } from 'next/headers';
import '@rainbow-me/rainbowkit/styles.css';
import './globals.css';
import { QueryProvider } from './QueryProvider';
import { NotifyProvider } from './components/notifications/notify';
import { Toaster } from './components/notifications/Toaster';
import { LiveAlerts } from './components/notifications/LiveAlerts';
import { TokenIconsProvider } from './components/ui/TokenIcons';
import { getTokenIcons } from '@/lib/stocks/coinbaseIcons';
import { Analytics } from '@vercel/analytics/next';
import { siteUrl } from '@/lib/share/siteUrl';
import { THEME_INIT_SCRIPT } from './components/layout/theme';
import { LangProvider } from './components/layout/Lang';
import { LANG_COOKIE, parseLang } from '@/lib/i18n/lang';
import { ModeProvider } from './components/layout/Mode';
import { MODE_COOKIE, parseMode } from '@/lib/mode';
import { cardPath } from '@/lib/share/cardUrl';
import { OG_ALT, OG_SIZE } from '@/lib/share/ogImage';

// Self-hosted at build time by next/font, so the CSP needs no extra font host.
// One variable file per script. `subsets` only picks what is preloaded: the Cyrillic file (Ukrainian) is in the CSS too,
// and a browser downloads it only when a page has Cyrillic text.
const manrope = Manrope({ subsets: ['latin'], variable: '--font-manrope', display: 'swap' });

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: 'Afterbook',
  description: "How far Coinbase's tokenized stocks on Base trade from the cash market, live, in shares, with real pool depth. Trade them from your own wallet.",
  // Proves domain ownership for the base.dev app registration's
  // "Add Domain" verification step — Base checks the live page for this tag.
  other: { 'base:app_id': '6a78ca7585896ee843331757' },
  // Fallback preview for any page without its own (each page sets one via lib/share/shareMeta.ts).
  openGraph: { images: [{ url: cardPath({ page: 'home' }), ...OG_SIZE, alt: OG_ALT }] },
  twitter: { card: 'summary_large_image', images: [{ url: cardPath({ page: 'home' }), alt: OG_ALT }] },
};

// Dark is the default and light is opt-in (saved choice, else the OS setting).
// Without this, a device set to light mode renders native form controls
// (checkbox, select, number input spinner) and the mobile browser chrome
// (status bar / address bar) in light colors on top of our near-black page.
// colorScheme forces the browser's native UI to the dark variant regardless
// of the OS preference; themeColor matches the mobile browser chrome to the
// page background instead of leaving it white.
export const viewport: Viewport = {
  colorScheme: 'dark light',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fafaf9' },
    { media: '(prefers-color-scheme: dark)', color: '#121214' },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading the per-request nonce here (set in middleware.ts) opts this
  // route out of static prerendering, which is required for Next to stamp
  // that same nonce onto the inline hydration scripts it renders — without
  // this, the CSP nonce in the response header wouldn't match anything in
  // a statically-baked page and hydration would still be blocked.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const jar = await cookies();
  const lang = parseLang(jar.get(LANG_COOKIE)?.value);
  const mode = parseMode(jar.get(MODE_COOKIE)?.value);
  const icons = await getTokenIcons();

  return (
    // suppressHydrationWarning: the init script sets data-theme on <html>
    // before React hydrates, which would otherwise read as a mismatch.
    // lang stays "en" while most pages are only in English; the translated parts carry their own `lang`.
    <html lang="en" className={manrope.variable} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        {/* For agents: the "read me first" and the short index (lib/agent/agentsMd.ts). In the head, not in
            metadata.alternates, which a page's own canonical would replace. */}
        <link rel="alternate" type="text/markdown" href="/AGENTS.md" title="Afterbook for agents" />
        <link rel="alternate" type="text/plain" href="/llms.txt" title="Afterbook index for LLMs" />
      </head>
      <body>
        <LangProvider initial={lang}>
          <ModeProvider initial={mode}>
            <QueryProvider>
              <NotifyProvider>
                <TokenIconsProvider icons={icons}>
                  {/* The header and ticker are in each route group's layout: app/(wallet) (pages that trade, with the wallet
                      providers) and app/(light) (pages without wallet code); error and not-found draw their own (SiteChrome). */}
                  {children}
                  <Toaster />
                  <LiveAlerts />
                  {/* Vercel Web Analytics: cookieless page views and visitor counts, no personal data. */}
                  <Analytics />
                </TokenIconsProvider>
              </NotifyProvider>
            </QueryProvider>
          </ModeProvider>
        </LangProvider>
      </body>
    </html>
  );
}
