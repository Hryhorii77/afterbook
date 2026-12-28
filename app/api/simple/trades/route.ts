import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { limitRead } from '@/lib/server/readGuard';
import { walletTrades } from '@/lib/swap/swapLog';

export const revalidate = 0;

// A wallet's own trades through Afterbook, for Simple's Home (lib/swap/profit.ts). Read-only, by address, as /api/lots is:
// the same trades are public onchain, each with Afterbook's Builder Code. Not cached, so a trade shows as soon as it is logged.
export async function GET(request: NextRequest) {
  const limited = limitRead(request, 'simple-trades');
  if (limited) return limited;
  const address = request.nextUrl.searchParams.get('address');
  if (!address || !isAddress(address, { strict: false })) return NextResponse.json({ error: 'valid address required' }, { status: 400 });
  try {
    const trades = await walletTrades(address);
    if (trades) return NextResponse.json({ trades }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[/api/simple/trades]', err instanceof Error ? err.message : err);
  }
  return NextResponse.json({ error: 'trades unavailable' }, { status: 503 });
}
