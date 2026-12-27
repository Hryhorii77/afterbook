import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getTape } from '@/lib/market/tape';
import { getGeoInfo } from '@/lib/server/geo';
import { findStock } from '@/lib/stocks/tokens';
import { simpleName } from '@/lib/stocks/simpleStocks';
import { MODE_COOKIE, parseMode, simpleRegion, simpleStockPath } from '@/lib/mode';
import { passkeyName } from '@/lib/wallet/passkeyName';
import { ModeSync } from '@/app/components/layout/Mode';
import { SimpleHome } from '@/app/components/simple/SimpleHome';

interface PageProps {
  params: Promise<{ symbol: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const stock = findStock((await params).symbol);
  // A preview (lib/mode.ts): the stock's public page is /<SYMBOL>.
  return { title: stock ? `${simpleName(stock)} — Afterbook` : 'Afterbook', robots: { index: false } };
}

// One stock in Simple: its price, and buying or selling it. Someone who isn't in the preview gets the stock's Pro page.
export default async function SimpleStockPage({ params }: PageProps) {
  const { symbol } = await params;
  const stock = findStock(symbol);
  if (!stock) notFound();
  const mode = parseMode((await cookies()).get(MODE_COOKIE)?.value);
  if (mode !== 'simple') redirect(`/${stock.symbol}`);
  if (symbol !== stock.symbol) redirect(simpleStockPath(stock.symbol));
  const [tape, geo] = await Promise.all([getTape(), getGeoInfo()]);
  return (
    <>
      <ModeSync mode={mode} />
      <SimpleHome passkey={passkeyName((await headers()).get('user-agent'))} region={simpleRegion(geo)} initialTape={tape} symbol={stock.symbol} />
    </>
  );
}
