// Chainlink's feeds for the stocks we track, and Coinbase's registry with their pause flags: addresses and ABIs only, so the
// server (lib/market/chainlink.ts, the tape) and the browser (the borrow panel's check before a loan) read the same ones.
import { parseAbi } from 'viem';

/** Coinbase's list (https://api.coinbase.com/v1/tokenized-stocks/nav-feeds), the ones for stocks we track. Each one's
 *  description() ("Coinbase NVDA / USD") and decimals() (8) were read on Base on 2026-12-29. The other tracked stocks have none. */
export const CHAINLINK_FEEDS: Record<string, `0x${string}`> = {
  ANTc: '0xeEDc7412E991a3F2BD693eb2aC7fB0F27d4660dA',
  TSLAc: '0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4',
  GOOGLc: '0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2',
  SNDKc: '0x388b0dC46C0Fb05A74BeE0994fa5b02c6Fcca2eA',
  MSTRc: '0xB3cE282CD188b35DA0E38D8Bc7d58e33173D202a',
  NVDAc: '0x04689a41629776563E6822F76f2e57D148d28513',
  SPCXc: '0x6A634B235903C4ad6376892180d6fF8612e3Fa68',
  METAc: '0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D',
  MSFTc: '0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c',
  AAPLc: '0x787f13dEa48Db0897CbCDD985de77809D837F988',
  AMZNc: '0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295',
};

/** Coinbase's registry: a token's multiplier and whether its feed is paused (a split or a dividend being applied: the feed
 *  then holds its last value, which must not be divided by the new multiplier). Read together, so the two always match. */
export const FEED_REGISTRY = '0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD' as const;

export const FEED_ABI = parseAbi(['function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)']);
export const REGISTRY_ABI = parseAbi(['function getOracleParams(address token) view returns (uint256 multiplier, bool paused)']);
