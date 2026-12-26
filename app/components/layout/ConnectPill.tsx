'use client';

import { useLang } from './Lang';

// The disconnected "Connect wallet" button. No wallet imports, so pages without wallet code (LightWalletButton) show
// exactly the same button as the real one (WalletButtonView) before anything is loaded. `loading`: the wallet code is
// downloading after a tap (several seconds on a slow phone), so the tap visibly did something.
export function ConnectPill({ onConnect, loading = false }: { onConnect?: () => void; loading?: boolean }) {
  const { lang, t } = useLang();
  return (
    <button
      type="button"
      className="wallet-connect-btn"
      lang={lang}
      onClick={onConnect}
      disabled={!onConnect}
      aria-busy={loading || undefined}
      title={t.wallet.optional}
    >
      {loading ? t.wallet.opening : t.wallet.connect}
    </button>
  );
}
