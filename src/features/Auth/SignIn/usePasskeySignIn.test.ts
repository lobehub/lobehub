import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePasskeySignIn } from './usePasskeySignIn';

const mocks = vi.hoisted(() => ({
  addPasskey: vi.fn(),
  legacySignIn: vi.fn(),
  serverConfig: { disableEmailPassword: false, enableLegacyPasskey: true },
  signIn: vi.fn(),
}));

vi.mock('react-router', () => ({
  useSearchParams: () => [new URLSearchParams({ callbackUrl: '/agent/a' })],
}));
vi.mock('@/libs/better-auth/auth-client', () => ({
  passkey: { addPasskey: mocks.addPasskey },
  signIn: { passkey: mocks.signIn },
  signInWithLegacyPasskey: mocks.legacySignIn,
}));
vi.mock('@/features/AuthShell/AuthServerConfigProvider', () => ({
  useAuthServerConfigStore: (selector: (s: unknown) => unknown) =>
    selector({ serverConfig: mocks.serverConfig }),
}));
vi.mock('@/features/User/UserLoginOrSignup/trackLoginOrSignupClicked', () => ({
  trackLoginOrSignupClicked: vi.fn(async () => {}),
}));

const cancelled = { data: null, error: { code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY' } };
const success = { data: { session: {} }, error: null };
const originalLocation = window.location;

const render = () => {
  const onLegacySignIn = vi.fn();
  const onSignedIn = vi.fn();
  const { result } = renderHook(() => usePasskeySignIn({ onLegacySignIn, onSignedIn }));
  return { onLegacySignIn, onSignedIn, result };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('PublicKeyCredential', class {});
  mocks.serverConfig = { disableEmailPassword: false, enableLegacyPasskey: true };
  Object.defineProperty(window, 'location', { configurable: true, value: { href: '' } });
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('usePasskeySignIn', () => {
  it('returns to the callback URL after signing in', async () => {
    mocks.signIn.mockResolvedValue(success);
    const { onLegacySignIn, onSignedIn, result } = render();

    await act(() => result.current.handlePasskeySignIn('current'));

    expect(onSignedIn).toHaveBeenCalledOnce();
    expect(onLegacySignIn).not.toHaveBeenCalled();
    expect(window.location.href).toBe('/agent/a');
  });

  it('offers the legacy passkey only after an attempt failed', async () => {
    mocks.signIn.mockResolvedValue(cancelled);
    const { onSignedIn, result } = render();
    expect(result.current.showLegacyPasskey).toBe(false);

    await act(() => result.current.handlePasskeySignIn('current'));

    expect(result.current.passkeyError).toBe('betterAuth.signin.passkey.failed');
    expect(result.current.passkeyLoading).toBeNull();
    expect(result.current.showLegacyPasskey).toBe(true);
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(window.location.href).toBe('');
  });

  it('never offers the legacy passkey on deployments without one', async () => {
    mocks.serverConfig.enableLegacyPasskey = false;
    mocks.signIn.mockResolvedValue(cancelled);
    const { result } = render();

    await act(() => result.current.handlePasskeySignIn('current'));

    expect(result.current.showLegacyPasskey).toBe(false);
  });

  it('recovers when the request itself fails', async () => {
    mocks.signIn.mockRejectedValue(new Error('offline'));
    const { result } = render();

    await act(() => result.current.handlePasskeySignIn('current'));

    expect(result.current.passkeyError).toBe('betterAuth.signin.passkey.failed');
    expect(result.current.passkeyLoading).toBeNull();
  });

  it('stays on the page after a legacy sign-in to offer a new passkey', async () => {
    mocks.legacySignIn.mockResolvedValue(success);
    const { onLegacySignIn, onSignedIn, result } = render();

    await act(() => result.current.handlePasskeySignIn('legacy'));

    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(onSignedIn).toHaveBeenCalledOnce();
    expect(onLegacySignIn).toHaveBeenCalledOnce();
    expect(window.location.href).toBe('');
  });

  it.each([
    ['created', { data: {}, error: null }],
    ['already there', { error: { code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' } }],
  ])('continues once the new passkey is %s', async (_, response) => {
    mocks.addPasskey.mockResolvedValue(response);
    const { result } = render();

    await act(() => result.current.handleCreatePasskey());

    expect(window.location.href).toBe('/agent/a');
  });

  it('lets the person retry or skip when the new passkey was not created', async () => {
    mocks.addPasskey.mockResolvedValue(cancelled);
    const { result } = render();

    await act(() => result.current.handleCreatePasskey());
    expect(result.current.createPasskeyError).toBe('betterAuth.signin.passkey.upgrade.failed');
    expect(result.current.creatingPasskey).toBe(false);
    expect(window.location.href).toBe('');

    act(() => result.current.handleSkipCreatePasskey());
    expect(window.location.href).toBe('/agent/a');
  });

  it('is hidden where passkeys cannot work', () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    expect(render().result.current.showPasskey).toBe(false);
  });

  it('is hidden on SSO-only deployments', () => {
    mocks.serverConfig.disableEmailPassword = true;
    expect(render().result.current.showPasskey).toBe(false);
  });
});
