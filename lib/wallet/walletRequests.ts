// The WalletConnect guard (walletGuard.ts) on this site's wagmi config, and what the screen reads from it (WalletRequest.tsx).
import type { Config } from 'wagmi';
import { connect, disconnect, getTransactionCount } from 'wagmi/actions';
import { base } from 'wagmi/chains';
import { OPEN_REQUESTS_KEY } from './openRequests';
import { carryOnlyWhen, onPanelGone } from './stillHere';
import { walletStopOf } from './walletStop';
import { recordLateRun } from '../agent/ruleStore';
import { createWalletGuard, type WcConnector, type WcProvider } from './walletGuard';

let config: Config | null = null;
export const walletGuard = createWalletGuard({
  chainId: base.id,
  connection: (uid) => config?.state.connections.get(uid) ?? null,
  txCount: (account) => getTransactionCount(config!, { address: account as `0x${string}`, chainId: base.id, blockTag: 'pending' }),
  connectElsewhere: async (old) => {
    // WalletConnect's own entry has the window with every wallet and the QR code.
    for (const connector of config!.connectors) {
      if (connector.type !== 'walletConnect' || connector.uid === old.uid || !((await connector.getProvider().catch(() => null)) as WcProvider | null)?.modal) continue;
      await connect(config!, { connector });
      const was = config!.connectors.find((c) => c.uid === old.uid);
      if (was) await disconnect(config!, { connector: was }).catch(() => {});
      return;
    }
    throw new Error('WalletConnect is not available.');
  },
  onRun: (late) => recordLateRun(late.run, late.hash),
  page: {
    onPhone: typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent),
    path: () => window.location.pathname,
    onOther: (fn) => {
      if (typeof window !== 'undefined') window.addEventListener?.('storage', (e) => e.key === OPEN_REQUESTS_KEY && fn());
    },
    hidden: () => document.visibilityState === 'hidden',
    onChange: (fn) => {
      if (typeof document === 'undefined') return;
      document.addEventListener('visibilitychange', fn);
    },
    // As WalletConnect does: an app's own address in this tab, a web address in a new one.
    open: (url) => void window.open(url, /^https?:/i.test(url) ? '_blank' : '_self', 'noreferrer noopener'),
  },
});

onPanelGone(walletGuard.leave);
carryOnlyWhen(() => config?.state.connections.get(config.state.current ?? '')?.connector.type === 'walletConnect');

/** After a wallet request ended here while the wallet still had it: `fn` runs if it is signed after all, with its transaction
 *  hash (null for a one-signature batch), so whoever asked can still write it down. */
export function ifSignedLate(e: unknown, fn: (hash: `0x${string}` | null) => void) {
  const id = walletStopOf(e)?.requestId;
  if (id) walletGuard.whenAnswered(id, (late) => fn(late.hash as `0x${string}` | null));
}

/** Base Account, extensions and wallet in-app browsers are left exactly as they are. */
export function guardWalletConnect(c: Config) {
  config = c;
  for (const connector of c.connectors ?? []) if (connector.type === 'walletConnect') walletGuard.install(connector as unknown as WcConnector);
}
