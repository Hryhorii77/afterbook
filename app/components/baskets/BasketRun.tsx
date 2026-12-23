'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

// What /build's two panels need to know about each other. Loading another basket replaces the buy and sell panels, so the
// picker is locked while one of them is asking the wallet, and they can't be used while another basket is loading.
interface BasketRun {
  running: boolean;
  setRunning: (running: boolean) => void;
  loading: boolean;
  setLoading: (loading: boolean) => void;
}

/** Exported for the test only; components use the provider and `useBasketRun`. */
export const BasketRunContext = createContext<BasketRun | null>(null);

export function BasketRunProvider({ children }: { children: ReactNode }) {
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(false);
  const value = useMemo(() => ({ running, setRunning, loading, setLoading }), [running, loading]);
  return <BasketRunContext.Provider value={value}>{children}</BasketRunContext.Provider>;
}

export function useBasketRun(): BasketRun {
  const run = useContext(BasketRunContext);
  if (!run) throw new Error('useBasketRun needs a BasketRunProvider');
  return run;
}
