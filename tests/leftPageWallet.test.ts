import { beforeEach, describe, expect, it, vi } from 'vitest';

// The stop itself: once the panel is gone, no wallet step may reach the wallet. The hook runs here as a plain function,
// with React's state held by hand and every wallet call replaced by a recorder.
const h = vi.hoisted(() => ({ cleanups: [] as (() => void)[], asked: [] as string[], chainId: 8453, during: null as (() => void) | null }));
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const HASH = `0x${'ab'.repeat(32)}`;

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useRef: (v: unknown) => ({ current: v }),
  useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
  useEffect: (fn: () => void | (() => void)) => {
    const off = fn();
    if (off) h.cleanups.push(off);
  },
}));
// The placeholder swap below has no real calldata to read its ETH value from.
vi.mock('../lib/swap/swap', async (original) => ({ ...(await original<typeof import('../lib/swap/swap')>()), swapValueOf: () => BigInt(0) }));
vi.mock('../lib/wallet/wagmiConfig', () => ({ wagmiConfig: {} }));
vi.mock('../app/components/notifications/notify', () => ({ useNotify: () => ({ notify: () => {} }) }));
vi.mock('wagmi/actions', () => ({ getPublicClient: () => null, waitForCallsStatus: async () => ({ status: 'pending' }) }));
vi.mock('wagmi', () => {
  const ask = (name: string) => async () => {
    h.asked.push(name);
    return HASH;
  };
  return {
    useAccount: () => ({ address: ACCOUNT, chainId: h.chainId }),
    useCapabilities: () => ({ data: undefined }),
    useConfig: () => ({}),
    usePublicClient: () => ({
      getCode: async () => {
        h.during?.(); // the person leaves while the swap's gas is being measured
        return '0x';
      },
      simulateCalls: async () => ({ results: [] }),
      getBalance: async () => BigInt(0),
      estimateFeesPerGas: async () => ({ maxFeePerGas: BigInt(1) }),
      waitForTransactionReceipt: async () => ({ status: 'success', from: ACCOUNT, to: ACCOUNT, logs: [], blockNumber: BigInt(1), transactionHash: HASH }),
    }),
    useReadContract: () => ({}),
    useSwitchChain: () => ({ switchChainAsync: ask('switch') }),
    useWriteContract: () => ({ writeContractAsync: ask('approve') }),
    useSendTransaction: () => ({ sendTransactionAsync: ask('swap') }),
    useSendCalls: () => ({ sendCallsAsync: ask('batch') }),
  };
});

import { useSwapWallet } from '../app/components/swap/useSwapWallet';
import { KYBER_ROUTER, type SwapTx } from '../lib/swap/swap';
import { LEFT_REVOKE, LeftPageError } from '../lib/swap/leftPage';
import { USDC } from '../lib/stocks/tokens';

const usdc = USDC.address as `0x${string}`;
const tx = { to: KYBER_ROUTER, data: '0xe21fd0e9', tokenIn: usdc, quote: {} } as unknown as SwapTx;
const leave = () => h.cleanups.forEach((off) => off());
const steps: [string, (w: ReturnType<typeof useSwapWallet>) => Promise<unknown>][] = [
  ['switch', (w) => w.ensureBase()],
  ['approve', (w) => w.approveExact(usdc, BigInt(5), 'reverted')],
  ['swap', (w) => w.sendSwap(tx, 'reverted')],
  ['batch', (w) => w.sendCheckedBatch([], () => null)],
];

beforeEach(() => {
  h.cleanups = [];
  h.asked = [];
  h.chainId = 1;
  h.during = null;
});

describe('a panel that is gone asks the wallet for nothing', () => {
  it.each(steps)('%s: asked while on screen, never after leaving', async (name, step) => {
    await step(useSwapWallet()).catch(() => {});
    expect(h.asked).toEqual([name]);
    h.asked = [];
    const wallet = useSwapWallet();
    leave();
    await expect(step(wallet)).rejects.toBeInstanceOf(LeftPageError);
    expect(h.asked).toEqual([]);
  });

  it('stops a swap when the person leaves while its gas is being measured', async () => {
    h.during = leave;
    await expect(useSwapWallet().sendSwap(tx, 'reverted')).rejects.toBeInstanceOf(LeftPageError);
    expect(h.asked).toEqual([]);
  });

  it('gives a stopped Revoke its own message', async () => {
    const wallet = useSwapWallet();
    leave();
    await expect(wallet.revokeRouter(usdc, 'reverted')).rejects.toThrow(LEFT_REVOKE);
    expect(h.asked).toEqual([]);
  });
});
