import { describe, expect, it } from 'vitest';
import { ContractFunctionExecutionError, TransactionRejectedRpcError, UnknownRpcError, UserRejectedRequestError, erc20Abi } from 'viem';
import { AfterSigningError, isDecline, LeftPageError, stopReason } from '../lib/swap/leftPage';

const unknown = (message: string) => new UnknownRpcError(new Error(message));

describe('telling a decline from any other end of a wallet request', () => {
  it('reads the wallet’s own words when viem only says "unknown RPC error"', () => {
    for (const said of ['User denied message signature', 'MetaMask Tx Signature: User denied transaction signature.', 'Rejected by user', 'User canceled', 'Request rejected', 'Declined']) {
      const e = unknown(said);
      expect(e.shortMessage).toBe('An unknown RPC error occurred.');
      expect(isDecline(e), said).toBe(true);
      expect(stopReason(e, 'the approval')).toBe('You declined the approval in your wallet');
    }
  });
  it('finds it under a wrapped contract call, and knows the standard codes', () => {
    const wrap = (cause: ConstructorParameters<typeof ContractFunctionExecutionError>[0]) =>
      new ContractFunctionExecutionError(cause, { abi: erc20Abi, functionName: 'approve', args: ['0x0000000000000000000000000000000000000001', BigInt(1)] });
    expect(isDecline(wrap(unknown('User denied transaction signature')))).toBe(true);
    expect(isDecline(wrap(new UserRejectedRequestError(new Error('no'))))).toBe(true);
    expect(isDecline({ message: 'Closed', code: 4001 })).toBe(true);
    expect(isDecline({ message: 'Closed', code: 5000 })).toBe(true);
  });
  it('does not call a node’s refusal, a lost connection or a failure after signing a decline', () => {
    expect(isDecline(unknown('transaction rejected by the node: nonce too low'))).toBe(false);
    expect(isDecline(new TransactionRejectedRpcError(new Error('transaction rejected: underpriced')))).toBe(false);
    expect(isDecline(unknown('Request expired. Please try again.'))).toBe(false);
    expect(isDecline(new AfterSigningError('The server rejected it'))).toBe(false);
    expect(isDecline(new LeftPageError('You declined it: User rejected the request.'))).toBe(false);
    expect(isDecline(undefined)).toBe(false);
  });
});
