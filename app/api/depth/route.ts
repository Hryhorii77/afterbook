import { NextResponse } from 'next/server';
import { getStock } from '@/lib/stocks/tokens';
import { getCachedPoolState, getClient, ERC20_ABI, MULTIPLIER_ONE } from '@/lib/market/quote';
import { getCachedLiquidityDistribution } from '@/lib/market/depth';
import { computeFeeAprWithFallback } from '@/lib/lp/feeApr';
import { limitRead } from '@/lib/server/readGuard';

export async function GET(request: Request) {
  const limited = limitRead(request, 'depth');
  if (limited) return limited;
  const { searchParams } = new URL(request.url);
  const symbol = searchParams.get('symbol') ?? '';

  const stock = getStock(symbol);
  if (!stock) {
    return NextResponse.json({ error: 'unknown symbol' }, { status: 400 });
  }

  try {
    const state = await getCachedPoolState(stock);
    if (state.multiplierRead === false) throw new Error(`shares per token not read for ${stock.symbol}`); // as getBuyQuoter
    const distribution = await getCachedLiquidityDistribution(stock, state);
    // Full-range fee APR (lib/lp/feeApr.ts); the range selector multiplies it
    // by the range's capital efficiency client-side (lib/lp/lpRange.ts
    // rangeAprPct), so it can update live while dragging.
    const [feeApr, totalSupplyRaw] = await Promise.all([
      computeFeeAprWithFallback(stock.symbol, stock, distribution.currentPriceUsd, state.multiplier).catch(() => null),
      // Live totalSupply() on the B20 token itself — the one piece of the
      // "is this token legit" question that's actually verifiable on-chain
      // from this app. The custodian/1:1-backing claim (Alpaca, per
      // Coinbase's own docs) is NOT something a Base RPC can confirm — the
      // UI cites it as the issuer's stated claim, not something this app
      // verified, on purpose.
      getClient()
        .readContract({ address: stock.tokenAddress as `0x${string}`, abi: ERC20_ABI, functionName: 'totalSupply' })
        .catch(() => null),
    ]);
    const totalSupplyShares =
      totalSupplyRaw != null ? (Number(totalSupplyRaw) / 10 ** stock.decimals) * (Number(state.multiplier) / MULTIPLIER_ONE) : null;

    return NextResponse.json({
      symbol: stock.symbol,
      ...distribution,
      fullRangeFeeAprPct: feeApr?.fullRangeAprPct ?? null,
      feeAprWindowDays: feeApr?.windowDays ?? null,
      feeAprEstimated: feeApr?.estimated ?? false,
      totalSupplyShares,
    });
  } catch (err) {
    // The cause goes to the server log, not the response (it can name RPC hosts, contract errors).
    console.error('[/api/depth]', err);
    return NextResponse.json({ error: 'depth unavailable' }, { status: 502 });
  }
}
