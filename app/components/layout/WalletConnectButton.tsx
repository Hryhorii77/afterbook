'use client';

import { useEffect, useRef, useState } from 'react';
import { useAccount, useDisconnect, useSwitchChain } from 'wagmi';
import { base } from 'wagmi/chains';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { forgetWallet } from '@/lib/wallet/savedConnection';
import { ConnectPill } from './ConnectPill';
import { useLang } from './Lang';
import { useMode } from './Mode';

const truncateAddr = (addr: string) => `${addr.slice(0, 6)}…${addr.slice(-4)}`;

const svgProps = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;
const CopyIcon = () => (
  <svg {...svgProps}>
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15V5a2 2 0 0 1 2-2h10" />
  </svg>
);
const CheckIcon = () => (
  <svg {...svgProps}>
    <path d="M20 6 9 17l-5-5" />
  </svg>
);
const ExternalIcon = () => (
  <svg {...svgProps}>
    <path d="M7 17 17 7" />
    <path d="M8 7h9v9" />
  </svg>
);
const ExitIcon = () => (
  <svg {...svgProps}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <path d="m16 17 5-5-5-5" />
    <path d="M21 12H9" />
  </svg>
);

// One entry point into the wallet connection (header, My Lots, Baskets all read the
// same wagmi state). Connected, it opens a small account panel instead of
// disconnecting on click; on any network but Base it turns amber, because every
// read and transaction here is Base-only.
export function WalletConnectButton() {
  const { address, chainId, connector } = useAccount();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: switching, error: switchError } = useSwitchChain();
  const { openConnectModal } = useConnectModal();
  const { shown } = useMode();

  // Every device opens RainbowKit's list (lib/wallet/wagmiConfig.ts builds a short one for phones: Base
  // Account, then WalletConnect's All Wallets window). Until 2026-11-03 phones skipped the list and
  // opened WalletConnect's window directly; Base Account needed the list back.
  const handleConnect = openConnectModal;

  // wagmi's disconnect() alone only clears local state, not the wallet extension's
  // own site permission — wallet_revokePermissions is what makes the next Connect
  // show a real fresh picker instead of silently reusing this address.
  const handleDisconnect = () => {
    window.ethereum?.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }).catch(() => {});
    forgetWallet();
    disconnect();
  };

  // Simple's start screen has its own two buttons (StartScreen.tsx); a third in the header would only confuse.
  if (shown === 'simple' && !address) return null;

  return (
    <WalletButtonView
      address={address}
      chainId={chainId}
      connectorName={connector?.name}
      onConnect={handleConnect}
      onDisconnect={handleDisconnect}
      onSwitch={() => switchChain({ chainId: base.id })}
      switching={switching}
      switchFailed={!!switchError}
    />
  );
}

export interface WalletButtonViewProps {
  address?: string;
  chainId?: number;
  connectorName?: string;
  onConnect?: () => void;
  onDisconnect: () => void;
  onSwitch: () => void;
  switching: boolean;
  switchFailed: boolean;
}

// Presentational half, so every state can be rendered with plain props (the wallet
// modal and a real connection can't be driven headlessly).
export function WalletButtonView({
  address,
  chainId,
  connectorName,
  onConnect,
  onDisconnect,
  onSwitch,
  switching,
  switchFailed,
}: WalletButtonViewProps) {
  const { lang, t: strings } = useLang();
  const t = strings.wallet;
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const handleDisconnect = () => {
    onDisconnect();
    setOpen(false);
  };

  const copy = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked (insecure context, permissions); the full address is shown in the panel to select.
    }
  };

  if (!address) return <ConnectPill onConnect={onConnect} />;

  // chainId is undefined while a connection is settling; only a known other chain is "wrong".
  const wrongNetwork = chainId !== undefined && chainId !== base.id;

  return (
    <div className="wallet-wrap" ref={wrapRef} lang={lang}>
      <button
        type="button"
        className={`wallet-connect-btn wallet-connect-btn-connected${wrongNetwork ? ' wallet-connect-btn-wrong' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t.wallet}
      >
        {wrongNetwork ? (
          t.wrongNetwork
        ) : (
          <>
            {truncateAddr(address)}
            <span className="wallet-chain">Base</span>
          </>
        )}
      </button>

      {open && (
        <div className="wallet-panel" role="dialog" aria-label={t.wallet}>
          <div className="bell-head">
            <span className="wallet-status">
              <span className="wallet-status-dot" aria-hidden="true" />
              {t.connected}
            </span>
            <button type="button" className="toast-close" onClick={() => setOpen(false)} aria-label={t.close}>
              ×
            </button>
          </div>

          <div className="wallet-id">
            <div className="wallet-id-short">{truncateAddr(address)}</div>
            {connectorName && <div className="wallet-id-sub">{connectorName}</div>}
          </div>
          <div className="wallet-full">{address}</div>

          <div className="wallet-actions">
            <button type="button" className="wallet-action" onClick={copy}>
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? t.copied : t.copy}
            </button>
            <a className="wallet-action" href={`https://basescan.org/address/${address}`} target="_blank" rel="noopener noreferrer">
              <ExternalIcon />
              Basescan
            </a>
          </div>

          <div className="wallet-section">
            <div className="wallet-section-title">{t.network}</div>
            {wrongNetwork ? (
              <>
                <p className="wallet-warn">{t.otherNetwork}</p>
                <button
                  type="button"
                  className="wallet-switch"
                  disabled={switching}
                  onClick={onSwitch}
                >
                  {switching ? t.checkWallet : t.switchToBase}
                </button>
                {switchFailed && <p className="wallet-warn">{t.switchFailed}</p>}
              </>
            ) : (
              <div className="wallet-net-ok">
                <span>Base</span>
                <span aria-hidden="true">✓</span>
              </div>
            )}
          </div>

          <button type="button" className="wallet-disconnect" onClick={handleDisconnect}>
            <span className="wallet-disconnect-label">
              <ExitIcon />
              {t.disconnect}
            </span>
            <span className="wallet-disconnect-note">{t.thisSiteOnly}</span>
          </button>
        </div>
      )}
    </div>
  );
}
