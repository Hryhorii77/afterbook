'use client';

// The two-step send both Aave panels share, for a wallet that can't batch (2026-12-24; one signature is aaveOneSignature.ts):
// the exact approval of the spoke, when needed, then the spoke call, each with the Builder Code and each followed to its
// receipt. The spoke (AAVE_MAG7_SPOKE) is the only spender, never for more than `approval.amount`.
// Nothing new is asked of the wallet once the panel is gone (lib/swap/leftPage.ts) or the wallet switched to another account
// (every call acts for the account it was built for): both checks sit right before each call.
import { base } from 'wagmi/chains';
import { encodeFunctionData, erc20Abi, type PublicClient } from 'viem';
import { BUILDER_CODE_SUFFIX } from '@/lib/wallet/builderCode';
import { AAVE_MAG7_SPOKE, SPOKE_ABI } from '@/lib/lending/aaveBorrow';
import { AfterSigningError, LeftPageError, leftAaveText, nothingOpen, openInWallet, stopReason } from '@/lib/swap/leftPage';
import type { Asked } from '@/lib/wallet/walletAsk';
import { ACCOUNT_CHANGED } from '../swap/useSwapWallet';
import { waitOk } from '../swap/waitOk';

type Hash = `0x${string}`;

export async function sendAaveTwoSteps(opts: {
  wallet: { hasLeft: () => boolean; mustBeOnScreen: (said?: string, asked?: Asked) => void; mustBeSameAccount: () => void };
  client: PublicClient | undefined;
  address: Hash | undefined;
  /** wagmi's writeContractAsync. */
  write: (call: never) => Promise<Hash>;
  /** Exactly this much of `token` for the spoke, or null when it can already spend it (or nothing is pulled). */
  approval: { token: Hash; amount: bigint; symbol: string; text: string } | null;
  /** The token an earlier approval already covers, when the call takes it and so needs no new one. */
  standing?: string | null;
  call: { functionName: 'multicall' | 'repay' | 'supply' | 'withdraw'; args: readonly unknown[] };
  /** Run again between the approval and the call, which can be minutes apart; it throws to stop there. */
  recheck?: () => Promise<void>;
  /** What the panel says when the spoke call is known to have failed. */
  reverted: string;
  /** What didn't happen, for a person who left ("Nothing was borrowed."). */
  nothing: string;
  /** Where the panel is, for the notification's link. */
  href: string;
  setBusy: (b: string) => void;
}): Promise<Hash> {
  const { wallet, approval, client } = opts;
  if (!client) throw new Error('Base is not reachable right now. Try again in a moment.');
  const send = opts.write as unknown as (call: Record<string, unknown>) => Promise<Hash>;
  let approved: 'no' | 'sent' | 'mined' = 'no';
  let sent = false;
  const approvalReverted = approval ? `The ${approval.symbol} approval reverted onchain. Nothing else was sent; only the network fee was paid.` : '';
  try {
    if (approval) {
      opts.setBusy(`approve-${approval.symbol}`);
      wallet.mustBeOnScreen(undefined, { kind: 'tx', to: approval.token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [AAVE_MAG7_SPOKE, approval.amount] }) });
      wallet.mustBeSameAccount();
      const hash = await send({ address: approval.token, abi: erc20Abi, functionName: 'approve', args: [AAVE_MAG7_SPOKE, approval.amount], chainId: base.id, dataSuffix: BUILDER_CODE_SUFFIX });
      approved = 'sent';
      opts.setBusy('confirming');
      await waitOk(client, opts.address, hash, approvalReverted);
      approved = 'mined';
      if (opts.recheck) {
        opts.setBusy('check');
        await opts.recheck().catch((e) => {
          wallet.mustBeOnScreen();
          wallet.mustBeSameAccount();
          throw e;
        });
      }
    }
    opts.setBusy('sign');
    wallet.mustBeOnScreen(undefined, { kind: 'tx', to: AAVE_MAG7_SPOKE, data: encodeFunctionData({ abi: SPOKE_ABI, ...opts.call } as Parameters<typeof encodeFunctionData>[0]) });
    wallet.mustBeSameAccount();
    const hash = await send({ address: AAVE_MAG7_SPOKE, abi: SPOKE_ABI, chainId: base.id, ...opts.call, dataSuffix: BUILDER_CODE_SUFFIX });
    sent = true;
    opts.setBusy('confirming');
    return await waitOk(client, opts.address, hash, opts.reverted);
  } catch (e) {
    const msg = (e as Error).message;
    // Sent: its own words say how it ended. A known failure leaves the approval behind, on screen or not.
    if (sent) throw msg === opts.reverted && approval && approved === 'mined' ? new AfterSigningError(`${opts.reverted} Your approval of ${approval.text} for Aave stays until it is used or revoked.`) : e;
    if (msg === ACCOUNT_CHANGED && approval && approved === 'mined') {
      throw new Error(`Your wallet switched to another account or disconnected, so this stopped after the approval. ${opts.nothing} Your approval of ${approval.text} for Aave, from the first account, stays until that account uses or revokes it.`);
    }
    if (!wallet.hasLeft() || msg === approvalReverted) throw e;
    throw new LeftPageError(
      leftAaveText({
        reason: approved === 'sent' ? null : stopReason(e, approved === 'no' && approval ? 'the approval' : 'the transaction'),
        nothing: opts.nothing,
        approved: approval && approved !== 'no' ? approval.text : null,
        unread: approved === 'sent',
        standing: approval ? null : opts.standing,
        unsure: approved !== 'sent' && !nothingOpen(e),
      }),
      opts.href,
      openInWallet(e),
      e,
    );
  }
}
