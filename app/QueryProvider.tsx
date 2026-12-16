'use client';

import { useState } from 'react';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';

// At the root, above the wallet providers (app/components/layout/WalletProviders.tsx), so wagmi's query cache (balances,
// allowances) isn't thrown away when moving between pages with and without wallet code. Created once per browser session
// (not per render): a fresh QueryClient on every render would drop the cache.
export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
