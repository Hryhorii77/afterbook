import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getTape } from '@/lib/market/tape';
import { getGeoInfo } from '@/lib/server/geo';
import { MODE_COOKIE, parseMode, simpleRegion } from '@/lib/mode';
import { ModeSync } from '@/app/components/layout/Mode';
import { SimpleHome } from '@/app/components/simple/SimpleHome';

// A preview (lib/mode.ts): the public list is /stocks.
export const metadata: Metadata = { title: 'Stocks — Afterbook', robots: { index: false } };

// Simple's list of stocks to buy. Someone who isn't in the preview gets Pro's.
export default async function SimpleStocksPage() {
  const mode = parseMode((await cookies()).get(MODE_COOKIE)?.value);
  if (mode !== 'simple') redirect('/stocks');
  const [tape, geo] = await Promise.all([getTape(), getGeoInfo()]);
  return (
    <>
      <ModeSync mode={mode} />
      <SimpleHome region={simpleRegion(geo)} initialTape={tape} list />
    </>
  );
}
