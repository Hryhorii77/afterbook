'use client';

import { useEffect } from 'react';
import { useAccount, useConfig } from 'wagmi';
import { getCallsStatus } from 'wagmi/actions';
import { reportSentSwaps } from './swapClient';

/** Reports the swaps an earlier page sent and never saw to the end (lib/swap/sentSwaps.ts). Draws nothing and asks the person
 *  nothing: a batch's status is a read the wallet answers by itself. */
export function SentSwaps() {
  // On a reload the address is back before the wallet is: until it has reconnected, it can't be asked about a batch.
  const { address, status } = useAccount();
  const connected = status === 'connected' ? address : undefined;
  const config = useConfig();
  useEffect(() => {
    void reportSentSwaps(connected, (id) => getCallsStatus(config, { id }));
  }, [connected, config]);
  return null;
}
