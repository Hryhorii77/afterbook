// The disconnected "Connect wallet" button. No wallet imports, so pages without wallet code (LightWalletButton) show
// exactly the same button as the real one (WalletButtonView) before anything is loaded. `loading`: the wallet code is
// downloading after a tap (several seconds on a slow phone), so the tap visibly did something.
export function ConnectPill({ onConnect, loading = false }: { onConnect?: () => void; loading?: boolean }) {
  return (
    <button
      type="button"
      className="wallet-connect-btn"
      onClick={onConnect}
      disabled={!onConnect}
      aria-busy={loading || undefined}
      title="Wallet optional: connect to see your lots or trade"
    >
      {loading ? 'Opening…' : 'Connect wallet'}
    </button>
  );
}
