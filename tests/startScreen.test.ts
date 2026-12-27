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
const { passkeyName } = await import('../lib/wallet/passkeyName');
import type { StartViewProps } from '../app/components/simple/StartScreen';

// Plan task 7 (2026-12-26): the sign-up buttons of the Simple version.
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 Version/27.2 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/150.0.0.0 Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/150.0.0.0 Safari/537.36';

describe('the start screen', () => {
  const html = (p: Partial<StartViewProps> = {}) => renderToStaticMarkup(createElement(StartView, { passkey: 'faceId', region: 'ok', state: 'idle', onCreate: () => {}, onWallet: () => {}, ...p }));

  const screen = () => renderToStaticMarkup(createElement(StartScreen, { passkey: 'faceId', region: 'ok' }));

  it('says Face ID on an iPhone only', () => {
    expect([IPHONE, ANDROID, MAC, '', null].map(passkeyName)).toEqual(['faceId', 'fingerprint', 'passkey', 'passkey', 'passkey']);
    expect(html()).toContain('Create account with Face ID');
    expect(html({ passkey: 'passkey' })).not.toContain('Face ID');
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
    expect(screen()).toContain('The first button opens');
  });
  it('the server HTML never offers sign-up: it cannot know whether a wallet is connected', () => {
    const page = renderToStaticMarkup(createElement(SimpleHome, { passkey: 'faceId', region: 'ok', initialTape: { rows: [] } as never }));
    expect(page).toContain('Loading…');
    expect(page).not.toContain('Create account');
  });
  it('every state says what happened, and Create stays tappable while waiting', () => {
    expect(new Set((['idle', 'waiting', 'closed', 'failed'] as const).map((state) => html({ state }))).size).toBe(4);
    expect(html({ state: 'waiting' })).not.toContain('disabled');
    expect(html()).toMatch(/Prices can fall\. .*Not for US persons/);
  });
});
