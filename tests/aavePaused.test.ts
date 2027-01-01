// A stock Aave has paused is no market to show, but a loan that rests on it must still be read whole.
import { expect, it, vi } from 'vitest';
import { STOCKS, USDC } from '../lib/stocks/tokens';

const NVDA = STOCKS.find((s) => s.symbol === 'NVDAc')!;
const AAPL = STOCKS.find((s) => s.symbol === 'AAPLc')!;
const FEED = '0x47B87f45bD4b579c39384BfDEc9B22aF43946E23';
const tokens = [NVDA.tokenAddress, AAPL.tokenAddress, USDC.address];
const answers: Record<string, (args: readonly bigint[]) => unknown> = {
  getReserveCount: () => BigInt(3),
  ORACLE: () => '0xaBaf048fD7675Ea34a84332371ffd5D55E322A47',
  getLiquidationConfig: () => ({ liquidationBonusFactor: 10_000 }),
  getReserve: ([id]) => ({ underlying: tokens[Number(id)], assetId: Number(id), decimals: id === BigInt(2) ? 6 : 8, dynamicConfigKey: 0 }),
  getReservesPrices: () => [BigInt(200e8), BigInt(300e8), BigInt(1e8)],
  getAddedAssets: () => BigInt(1e12),
  getAssetTotalOwed: () => BigInt(1e11),
  getAssetLiquidity: () => BigInt(9e11),
  getAssetDrawnRate: () => BigInt(0),
  getAssetConfig: () => ({ liquidityFee: 0 }),
  getSpokeConfig: () => ({ drawCap: 1e6, addCap: 1e6 }),
  getReserveConfig: ([id]) => ({ paused: id === BigInt(0) }),
  getDynamicReserveConfig: () => ({ collateralFactor: 7000, maxLiquidationBonus: 10_500, liquidationFee: 0 }),
  getReserveSource: ([id]) => (id === BigInt(0) ? FEED : Promise.reject(new Error('not read'))),
  getReserveSuppliedAssets: () => BigInt(1e10),
  getUserAccountData: () => ({ healthFactor: BigInt(2e18), borrowCount: BigInt(1) }),
  getUserTotalDebt: () => BigInt(700e6),
  getUserSuppliedAssets: ([id]) => (id === BigInt(0) ? BigInt(10e8) : BigInt(0)),
  getUserReserveStatus: () => [true, false],
};
vi.mock('../lib/market/quote', async (real) => ({
  ...(await real<object>()),
  getClient: () => ({ readContract: async ({ functionName, args = [] }: { functionName: string; args?: readonly bigint[] }) => answers[functionName](args), multicall: async () => [] }),
  getCachedPoolState: async () => Promise.reject(new Error('not read here')),
}));
vi.mock('../lib/lending/morpho', () => ({ getMorphoStockMarkets: async () => [] }));

it('is left out of the markets and kept in a wallet’s loan', async () => {
  const { getAaveStockLending } = await import('../lib/lending/aave');
  const { getWalletLoans } = await import('../lib/lending/loanPositions');
  const aave = await getAaveStockLending();
  expect(aave.markets.map((m) => m.symbol)).toEqual(['AAPLc']);
  expect(aave.reserves.map((m) => m.symbol)).toEqual(['NVDAc', 'AAPLc']);
  // Each stock's feed is the one Aave names, and one that can't be read never takes the panel away.
  expect(aave.reserves.map((m) => m.feed)).toEqual([FEED, null]);
  const [loan] = await getWalletLoans('0x1111111111111111111111111111111111111111');
  expect(loan.collateral).toMatchObject([{ symbol: 'NVDAc', amount: 10, oraclePriceUsd: 200 }]);
});
