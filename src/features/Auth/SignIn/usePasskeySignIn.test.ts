import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePasskeySignIn } from './usePasskeySignIn';

const mocks = vi.hoisted(() => ({
  addPasskey: vi.fn(),
  callbackUrl: '/agent/a',
  deletePasskey: vi.fn(),
  legacySignIn: vi.fn(),
  listPasskeys: vi.fn(),
  serverConfig: {} as Record<string, unknown>,
  signIn: vi.fn(),
}));

vi.mock('react-router', () => ({
  useSearchParams: () => [new URLSearchParams({ callbackUrl: mocks.callbackUrl })],
}));
vi.mock('@/libs/better-auth/auth-client', () => ({
  passkey: {
    addPasskey: mocks.addPasskey,
    deletePasskey: mocks.deletePasskey,
    listUserPasskeys: mocks.listPasskeys,
  },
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
const legacySuccess = {
  ...success,
  webauthn: { response: { authenticatorAttachment: 'platform', id: 'cred-old' } },
};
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
  mocks.callbackUrl = '/agent/a';
  mocks.serverConfig = {
    appOrigin: 'https://app.example.com',
    disableEmailPassword: false,
    enableLegacyPasskey: true,
  };
  Object.defineProperty(window, 'location', { configurable: true, value: { href: '' } });
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  vi.useRealTimers();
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

  it('returns to the app when it runs on another origin than the sign-in page', async () => {
    mocks.callbackUrl = 'https://app.example.com/agent/a?tab=1';
    mocks.signIn.mockResolvedValue(success);
    const { result } = render();

    await act(() => result.current.handlePasskeySignIn('current'));

    expect(window.location.href).toBe('https://app.example.com/agent/a?tab=1');
  });

  it('does not follow a callback URL to any other origin', async () => {
    mocks.callbackUrl = 'https://app.example.com.evil.com/agent/a';
    mocks.signIn.mockResolvedValue(success);
    const { result } = render();

    await act(() => result.current.handlePasskeySignIn('current'));

    expect(window.location.href).toBe('/');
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
    // The passkey button cannot offer a legacy passkey, so it must not become the last used one.
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(onLegacySignIn).toHaveBeenCalledOnce();
    expect(window.location.href).toBe('');
  });

  describe('after signing in with a legacy passkey', () => {
    const signInWithLegacy = async () => {
      mocks.legacySignIn.mockResolvedValue(legacySuccess);
      const view = render();
      await act(() => view.result.current.handlePasskeySignIn('legacy'));
      return view;
    };

    beforeEach(() => {
      mocks.listPasskeys.mockResolvedValue({
        data: [
          { credentialID: 'cred-new', id: 'new' },
          { credentialID: 'cred-ipad', id: 'ipad' },
          { credentialID: 'cred-old', id: 'old' },
        ],
        error: null,
      });
      mocks.deletePasskey.mockResolvedValue({ data: { status: true }, error: null });
    });

    it('replaces only the passkey used, before leaving the page', async () => {
      mocks.addPasskey.mockResolvedValue({ data: {}, error: null });
      let hrefWhenDeleting: string | undefined;
      mocks.deletePasskey.mockImplementation(async () => {
        hrefWhenDeleting = window.location.href;
        return { data: { status: true }, error: null };
      });
      const { onSignedIn, result } = await signInWithLegacy();
      expect(mocks.deletePasskey).not.toHaveBeenCalled();
      expect(result.current.replacesLegacyPasskey).toBe(true);

      await act(() => result.current.handleCreatePasskey());

      expect(mocks.deletePasskey.mock.calls).toEqual([[{ id: 'old' }]]);
      // Leaving the page would cancel the request.
      expect(hrefWhenDeleting).toBe('');
      expect(onSignedIn).toHaveBeenCalledOnce();
      expect(window.location.href).toBe('/agent/a');
    });

    it.each([
      ['refused', async () => ({ data: null, error: { status: 500 } })],
      [
        'offline',
        async () => {
          throw new Error('offline');
        },
      ],
    ])('continues when deleting the old passkey is %s', async (_, respond) => {
      mocks.addPasskey.mockResolvedValue({ data: {}, error: null });
      mocks.deletePasskey.mockImplementation(respond);
      const { result } = await signInWithLegacy();

      await act(() => result.current.handleCreatePasskey());

      expect(result.current.createPasskeyError).toBe('');
      expect(window.location.href).toBe('/agent/a');
    });

    it.each([
      ['on another device, such as a phone by QR code', 'cross-platform'],
      ['somewhere the browser does not tell', undefined],
    ])('keeps a passkey that is %s', async (_, authenticatorAttachment) => {
      mocks.legacySignIn.mockResolvedValue({
        ...success,
        webauthn: { response: { authenticatorAttachment, id: 'cred-old' } },
      });
      mocks.addPasskey.mockResolvedValue({ data: {}, error: null });
      const { result } = render();
      await act(() => result.current.handlePasskeySignIn('legacy'));
      expect(result.current.replacesLegacyPasskey).toBe(false);

      await act(() => result.current.handleCreatePasskey());

      expect(mocks.deletePasskey).not.toHaveBeenCalled();
      expect(window.location.href).toBe('/agent/a');
    });

    it('continues when deleting the old passkey never ends', async () => {
      vi.useFakeTimers();
      mocks.addPasskey.mockResolvedValue({ data: {}, error: null });
      mocks.deletePasskey.mockReturnValue(new Promise(() => {}));
      const { result } = await signInWithLegacy();

      await act(async () => {
        void result.current.handleCreatePasskey();
        await vi.runAllTimersAsync();
      });

      expect(window.location.href).toBe('/agent/a');
    });

    it('keeps the old passkey when this device already had a new one', async () => {
      mocks.addPasskey.mockResolvedValue({
        error: { code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' },
      });
      const { onSignedIn, result } = await signInWithLegacy();

      await act(() => result.current.handleCreatePasskey());

      expect(mocks.deletePasskey).not.toHaveBeenCalled();
      expect(onSignedIn).toHaveBeenCalledOnce();
      expect(window.location.href).toBe('/agent/a');
    });

    it('keeps the old passkey when creating failed and the person skipped', async () => {
      mocks.addPasskey.mockResolvedValue(cancelled);
      const { result } = await signInWithLegacy();

      await act(() => result.current.handleCreatePasskey());
      act(() => result.current.handleSkipCreatePasskey());

      expect(mocks.deletePasskey).not.toHaveBeenCalled();
      expect(window.location.href).toBe('/agent/a');
    });
  });

  it('lets the person retry or skip when the new passkey was not created', async () => {
    mocks.addPasskey.mockResolvedValue(cancelled);
    const { onSignedIn, result } = render();

    await act(() => result.current.handleCreatePasskey());
    expect(result.current.createPasskeyError).toBe('betterAuth.signin.passkey.upgrade.failed');
    expect(result.current.creatingPasskey).toBe(false);
    expect(window.location.href).toBe('');

    act(() => result.current.handleSkipCreatePasskey());
    expect(onSignedIn).not.toHaveBeenCalled();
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
