import { beforeEach, describe, expect, it, vi } from 'vitest';

// The stop itself: once the panel is gone, no wallet step may reach the wallet. The hook runs here as a plain function,
// with React's state held by hand and every wallet call replaced by a recorder.
const h = vi.hoisted(() => ({ cleanups: [] as (() => void)[], asked: [] as string[], chainId: 8453, during: null as (() => void) | null, connected: '', refuse: null as unknown, told: [] as { title: string; body?: string; href?: string }[] }));
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const HASH = `0x${'ab'.repeat(32)}`;

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useRef: (v: unknown) => ({ current: v }),
  useContext: () => ({ lang: 'en' }),
  useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
  useEffect: (fn: () => void | (() => void)) => {
    const off = fn();
    if (off) h.cleanups.push(off);
  },
}));
// The placeholder swap below has no real calldata to read its ETH value from.
vi.mock('../lib/swap/swap', async (original) => ({ ...(await original<typeof import('../lib/swap/swap')>()), swapValueOf: () => BigInt(0) }));
vi.mock('../lib/wallet/wagmiConfig', () => ({ wagmiConfig: {} }));
vi.mock('../app/components/notifications/notify', () => ({ useNotify: () => ({ notify: (n: { title: string }) => void h.told.push(n) }) }));
vi.mock('wagmi/actions', () => ({ getAccount: () => ({ address: h.connected }), getPublicClient: () => null, waitForCallsStatus: async () => ({ status: 'pending' }) }));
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
    useSendTransaction: () => ({ sendTransactionAsync: async () => (h.refuse ? Promise.reject(h.refuse) : ask('swap')()) }),
    useSendCalls: () => ({ sendCallsAsync: ask('batch') }),
  };
});

import { encodeFunctionData, parseAbi } from 'viem';
import { ACCOUNT_CHANGED, useSwapWallet, useTxRun } from '../app/components/swap/useSwapWallet';
import { KYBER_ROUTER, type SwapTx } from '../lib/swap/swap';
import { LEFT_REVOKE, LeftPageError, isDecline, openInWallet } from '../lib/swap/leftPage';
import { WalletStopError } from '../lib/wallet/walletStop';
import { USDC } from '../lib/stocks/tokens';

const usdc = USDC.address as `0x${string}`;
const routerAbi = parseAbi([
  'struct SwapDescriptionV2 { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }',
  'struct SwapExecutionParams { address callTarget; address approveTarget; bytes targetData; SwapDescriptionV2 desc; bytes clientData; }',
  'function swap(SwapExecutionParams execution) payable returns (uint256, uint256)',
  'function swapSimpleMode(address caller, SwapDescriptionV2 desc, bytes executorData, bytes clientData) returns (uint256, uint256)',
]);
/** A swap that pays `to`. */
const swapFor = (to: `0x${string}`) =>
  ({
    to: KYBER_ROUTER,
    tokenIn: usdc,
    quote: {},
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: 'swapSimpleMode',
      args: [KYBER_ROUTER, { srcToken: usdc, dstToken: OTHER, srcReceivers: [], srcAmounts: [], feeReceivers: [], feeAmounts: [], dstReceiver: to, amount: BigInt(5), minReturnAmount: BigInt(1), flags: BigInt(0), permit: '0x' }, '0x', '0x'],
    }),
  }) as unknown as SwapTx;
const tx = swapFor(ACCOUNT);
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
  h.refuse = null;
  h.connected = ACCOUNT;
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

describe('a transaction signed after its panel was left', () => {
  it('is told, though the panel’s error is about leaving; an approval alone isn’t', async () => {
    for (const asked of ['trade', 'approve'] as const) {
      h.told.length = 0;
      let sign = (_: `0x${string}`) => {};
      const ended = new WalletStopError('expired', asked, new Promise((r) => (sign = r)));
      const left = new LeftPageError('Nothing was borrowed.', '/borrow', true, ended);
      expect([isDecline(left), openInWallet(left)]).toEqual([false, false]); // its own error, not the one it stands for
      const { run } = useTxRun({ declined: '', declinedTitle: '', declinedBody: '', failedTitle: 'Stopped' });
      await run('swap', async () => {
        throw left;
      });
      expect(h.told.map((n) => n.body)).toEqual(['Nothing was borrowed.']);
      sign(HASH as `0x${string}`);
      await new Promise((r) => setTimeout(r, 0));
      expect(h.told.slice(1).map((n) => n.href)).toEqual(asked === 'trade' ? [`https://basescan.org/tx/${HASH}`] : []);
    }
  });
});

describe('what waits for the run going on now', () => {
  it('runs at its end, however it ended, and at once when nothing runs', async () => {
    const { run, whenIdle } = useTxRun({ declined: '', declinedTitle: '', declinedBody: '', failedTitle: 'Stopped' });
    const did: string[] = [];
    whenIdle(() => did.push('idle'));
    await run('swap', async () => {
      whenIdle(() => did.push('card gone'));
      did.push('still asking');
      throw new Error('User rejected the request.');
    });
    expect(did).toEqual(['idle', 'still asking', 'card gone']);
  });
});

describe('a wallet that switched accounts', () => {
  it('never sends a swap that pays the account it was built for', async () => {
    await expect(useSwapWallet().sendSwap(swapFor(OTHER), 'reverted')).rejects.toThrow(ACCOUNT_CHANGED);
    expect(h.asked).toEqual([]);
  });

  it.each(steps.slice(1))('%s: not asked once the account changed after the run began', async (_name, step) => {
    const wallet = useSwapWallet();
    h.connected = OTHER;
    await expect(step(wallet)).rejects.toThrow(ACCOUNT_CHANGED);
    expect(h.asked).toEqual([]);
  });

  it('stops a swap when the account changes while its gas is being measured', async () => {
    h.during = () => (h.connected = OTHER);
    await expect(useSwapWallet().sendSwap(tx, 'reverted')).rejects.toThrow(ACCOUNT_CHANGED);
    expect(h.asked).toEqual([]);
  });
});

// What `/rules` keeps of a run (`noteAsked`) goes by this: gone too early, a run can be bought twice; kept too long, it is held for nothing.
describe('the note of a swap the wallet was asked for', () => {
  const never = new Promise<never>(() => {});
  const swap = async (refuse: unknown) => {
    h.refuse = refuse;
    const over = vi.fn();
    const onAsk = vi.fn(() => over);
    await useSwapWallet().sendSwap(tx, 'reverted', undefined, undefined, undefined, onAsk).catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(onAsk).toHaveBeenCalledTimes(1);
    return over.mock.calls.length > 0;
  };
  it.each([
    ['sent', null, true],
    ['declined in the wallet', Object.assign(new Error('User rejected'), { code: 4001 }), true],
    ['cancelled here', new WalletStopError('stopped', 'trade', never, never), false],
    ['not answered in time', new WalletStopError('expired', 'trade', never, never), false],
    ['cancelled here, then declined in the wallet', new WalletStopError('stopped', 'trade', never, Promise.resolve()), true],
    ['cancelled here, then signed', new WalletStopError('stopped', 'trade', Promise.resolve(HASH as `0x${string}`), never), true],
    ['never sent', new WalletStopError('unsent', 'trade', never, never), true],
  ] as const)('%s: gone is %s', async (_, refuse, gone) => expect(await swap(refuse)).toBe(gone));
});
