// The USDC a Base Account wallet should keep for its network fee (2026-11-25): Base Account usually takes the fee in
// USDC from the same wallet after the calls run, on one-signature and two-step sends alike, so spending the whole
// balance can pass the dry run and still fail. About 1–2 cents a transaction on 2026-11-24; 5 cents leaves room.
// With no USDC it paid the fee in ETH (owner's trades, 2026-12-28); how it picks isn't documented.
// Pure, for the panels and the tests.

/** 0.05 USDC (raw, 6 decimals). */
export const USDC_FEE_RESERVE_RAW = BigInt(50_000);

/** What a USDC Max may spend from `balance` when the wallet pays its fee in USDC: never below zero. */
export const afterFeeReserve = (balance: bigint) => (balance > USDC_FEE_RESERVE_RAW ? balance - USDC_FEE_RESERVE_RAW : BigInt(0));

/** Whether spending `spend` of `balance` leaves less than the reserve (and isn't already over the balance, which
 *  has its own message). */
export const leavesNoFeeRoom = (spend: bigint, balance: bigint) => spend > BigInt(0) && spend <= balance && spend + USDC_FEE_RESERVE_RAW > balance;

export const FEE_RESERVE_NOTE = 'Base Account usually takes its network fee in USDC from this wallet: leave about $0.05 of USDC so this can go through.';

/** Paying with ETH while holding a few cents of USDC: which of the two pays the fee isn't known. */
export const LITTLE_USDC_NOTE = 'This wallet holds less than $0.05 of USDC. If Base Account takes its network fee from that and it isn’t enough, the buy won’t go through: add a little USDC and try again.';

/** Which coin the network fee is paid in, the same sentence on every panel. */
export const NETWORK_FEE_NOTE = 'Network fees are paid in ETH on Base. Base Account usually takes them in USDC, or in ETH if you have no USDC.';
