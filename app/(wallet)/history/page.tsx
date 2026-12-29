import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getTape } from '@/lib/market/tape';
import { getMultiplierHistory } from '@/lib/stocks/multiplierHistory';
import { getGeoInfo } from '@/lib/server/geo';
import { HISTORY_PATH, MODE_COOKIE, parseMode, simpleRegion, switchTarget } from '@/lib/mode';
import { ModeSync } from '@/app/components/layout/Mode';
import { SimpleHome } from '@/app/components/simple/SimpleHome';

// A preview (lib/mode.ts), and one person's own page.
export const metadata: Metadata = { title: 'History — Afterbook', robots: { index: false } };

// The wallet's trades in Simple. Someone who isn't in the preview gets Pro's page about their wallet.
export default async function HistoryPage() {
  const mode = parseMode((await cookies()).get(MODE_COOKIE)?.value);
  if (mode !== 'simple') redirect(switchTarget(HISTORY_PATH));
  const [tape, geo, { actions, scanned }] = await Promise.all([getTape(), getGeoInfo(), getMultiplierHistory()]);
  return (
    <>
      <ModeSync mode={mode} />
      <SimpleHome region={simpleRegion(geo)} initialTape={tape} history={scanned ? actions : null} />
    </>
  );
}
