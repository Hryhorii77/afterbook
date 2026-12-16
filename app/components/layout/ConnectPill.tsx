// The disconnected "Connect wallet" button. No wallet imports, so pages without wallet code (LightWalletButton) show
// exactly the same button as the real one (WalletButtonView) before anything is loaded.
export function ConnectPill({ onConnect }: { onConnect?: () => void }) {
  return (
    <button type="button" className="wallet-connect-btn" onClick={onConnect} disabled={!onConnect} title="Wallet optional: connect to see your lots or trade">
      Connect wallet
    </button>
  );
}
