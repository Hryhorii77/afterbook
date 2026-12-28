import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

let connectError: unknown = null;
vi.mock('@rainbow-me/rainbowkit', () => ({ useConnectModal: () => ({}) }));
vi.mock('wagmi', async (original) => ({
  ...(await original<typeof import('wagmi')>()),
  useAccount: () => ({ status: 'disconnected' }),
  useConnectors: () => [],
  useConnect: () => ({ connect: () => {}, isPending: false, error: connectError }),
}));
vi.mock('../lib/wallet/wagmiConfig', () => ({ isRestoringWallet: () => false, onWalletStatus: () => () => {} }));
const { SimpleHome } = await import('../app/components/simple/SimpleHome');
const { StartScreen, StartView } = await import('../app/components/simple/StartScreen');
import type { StartViewProps } from '../app/components/simple/StartScreen';

// Plan task 7 (2026-12-26): the sign-up buttons of the Simple version.
describe('the start screen', () => {
  const html = (p: Partial<StartViewProps> = {}) => renderToStaticMarkup(createElement(StartView, { region: 'ok', state: 'idle', onCreate: () => {}, onWallet: () => {}, ...p }));

  const screen = () => renderToStaticMarkup(createElement(StartScreen, { region: 'ok' }));

  it('both buttons and the note say the same on every device', () => {
    expect(html()).toContain('>Create account or sign in<');
    expect(html()).toContain('>I have a wallet<');
    expect(html()).toContain('Use your email or a passkey');
    expect(html({ state: 'waiting' })).toContain('tap “Create account or sign in” again');
  });
  it('says trading is off in the US and where the country is unknown, and nothing about it elsewhere', () => {
    expect(html()).not.toContain('Trading is off');
    expect(html({ region: 'us' })).toContain('Trading is off in the United States');
    expect(html({ region: 'unknown' })).toContain('tell which country');
  });
  it('a cancelled sign-up reads as closed however deep the wallet put it; a blocked pop-up as failed', () => {
    connectError = { name: 'UnknownRpcError', message: 'Unknown', cause: { message: 'outer', cause: { code: 4001, message: 'x' } } };
    expect(screen()).toContain('The window was closed');
    connectError = { code: -32603, message: 'Popup window was blocked' };
    expect(screen()).toContain('Allow pop-ups');
    connectError = null;
    expect(screen()).toContain('Opens Base Account by Coinbase');
  });
  it('the server HTML never offers sign-up: it cannot know whether a wallet is connected', () => {
    const page = renderToStaticMarkup(createElement(SimpleHome, { region: 'ok', initialTape: { rows: [] } as never }));
    expect(page).toContain('Loading…');
    expect(page).not.toContain('Create account');
  });
  it('every state says what happened, and Create stays tappable while waiting', () => {
    expect(new Set((['idle', 'waiting', 'closed', 'failed'] as const).map((state) => html({ state }))).size).toBe(4);
    expect(html({ state: 'waiting' })).not.toContain('disabled');
    expect(html()).toMatch(/Prices can fall\. .*Not for US persons/);
  });
});
