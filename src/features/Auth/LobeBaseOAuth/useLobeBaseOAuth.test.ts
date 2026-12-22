import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  consumeLobeBaseRedirectTx,
  LOBEBASE_OAUTH_MESSAGE_TYPE,
  persistLobeBaseOAuthResult,
  readLobeBaseOAuthResult,
} from './pkce';
import { useLobeBaseOAuth } from './useLobeBaseOAuth';

const mockGetConfig = vi.hoisted(() => vi.fn());
const mockExchange = vi.hoisted(() => vi.fn());
const mockRefreshList = vi.hoisted(() => vi.fn());
const mockRefreshDetail = vi.hoisted(() => vi.fn());
const mockGetBusinessTrpcHeaders = vi.hoisted(() => vi.fn<() => Promise<Record<string, string>>>());

let activeAiProvider: string | undefined = 'lobebase';

vi.mock('@/const/version', () => ({ isDesktop: false }));
vi.mock('@/business/client/trpc-headers', () => ({
  getBusinessTrpcHeaders: mockGetBusinessTrpcHeaders,
}));
vi.mock('@/services/aiProvider', () => ({
  aiProviderService: {
    exchangeLobeBaseOAuthCode: mockExchange,
    getLobeBaseOAuthConfig: mockGetConfig,
  },
}));
vi.mock('@/store/aiInfra', () => ({
  useAiInfraStore: {
    getState: () => ({
      activeAiProvider,
      refreshAiProviderDetail: mockRefreshDetail,
      refreshAiProviderList: mockRefreshList,
    }),
  },
}));
vi.mock('@/services/electron/system', () => ({
  electronSystemService: { openExternalLink: vi.fn() },
}));
vi.mock('@/store/electron', () => ({
  useElectronStore: { getState: () => ({}) },
}));
vi.mock('@/store/electron/selectors', () => ({
  electronSyncSelectors: { remoteServerUrl: () => '' },
}));

describe('useLobeBaseOAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    activeAiProvider = 'lobebase';
    mockGetBusinessTrpcHeaders.mockResolvedValue({});
    mockGetConfig.mockResolvedValue({ authorizeBaseUrl: 'https://lobebase.com' });
    mockExchange.mockResolvedValue({
      keyId: 'key_1',
      keyName: 'LobeHub · localhost',
      organizationId: 'org_1',
      organizationName: 'Personal',
    });
    mockRefreshList.mockResolvedValue(undefined);
    mockRefreshDetail.mockResolvedValue(undefined);
  });

  it('opens a popup, exchanges callback code via aiProviderService, and refreshes provider list and detail', async () => {
    const fakePopup = {
      close: vi.fn(),
      closed: false,
      location: { href: '' },
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(fakePopup);

    const onSuccess = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() => useLobeBaseOAuth({ onError, onSuccess }));

    let connectPromise!: Promise<void>;
    act(() => {
      connectPromise = result.current.connect();
    });

    await vi.waitFor(() => {
      expect(fakePopup.location.href).toContain('https://lobebase.com/oauth/authorize');
    });

    const authUrl = new URL(fakePopup.location.href);
    const state = authUrl.searchParams.get('state')!;
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('callback_url')).toBe(
      `${window.location.origin}/oauth/callback/lobebase`,
    );

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            code: 'lbc_auth_code',
            state,
            type: LOBEBASE_OAUTH_MESSAGE_TYPE,
          },
          origin: window.location.origin,
        }),
      );
    });

    await act(async () => {
      await connectPromise;
    });

    expect(mockExchange).toHaveBeenCalledWith({
      callbackUrl: `${window.location.origin}/oauth/callback/lobebase`,
      code: 'lbc_auth_code',
      codeVerifier: expect.stringMatching(/^[\w-]{43}$/),
    });
    expect(mockRefreshList).toHaveBeenCalledTimes(1);
    expect(mockRefreshDetail).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith({
      keyId: 'key_1',
      keyName: 'LobeHub · localhost',
      organizationId: 'org_1',
      organizationName: 'Personal',
    });
    expect(onError).not.toHaveBeenCalled();
    expect(readLobeBaseOAuthResult(state)).toBeNull();
  });

  it('recovers authorization via localStorage handoff when COOP blocks window.opener', async () => {
    const fakePopup = {
      close: vi.fn(),
      closed: false,
      location: { href: '' },
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(fakePopup);
    activeAiProvider = undefined;

    const onSuccess = vi.fn();
    const { result } = renderHook(() => useLobeBaseOAuth({ onSuccess }));

    let connectPromise!: Promise<void>;
    act(() => {
      connectPromise = result.current.connect();
    });

    await vi.waitFor(() => {
      expect(fakePopup.location.href).toContain('https://lobebase.com/oauth/authorize');
    });

    const state = new URL(fakePopup.location.href).searchParams.get('state')!;
    const payload = {
      code: 'lbc_storage_code',
      state,
      type: LOBEBASE_OAUTH_MESSAGE_TYPE,
    } as const;

    act(() => {
      persistLobeBaseOAuthResult(payload);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: `lobebase_oauth_result:${state}`,
          newValue: JSON.stringify(payload),
          storageArea: localStorage,
        }),
      );
    });

    await act(async () => {
      await connectPromise;
    });

    expect(mockExchange).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'lbc_storage_code' }),
    );
    expect(mockRefreshList).toHaveBeenCalledTimes(1);
    expect(mockRefreshDetail).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('preserves active workspaceId when falling back to same-tab redirect', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    mockGetBusinessTrpcHeaders.mockResolvedValue({ 'X-Workspace-Id': 'ws_team_1' });
    const assignMock = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      assign: assignMock,
      hash: '',
      origin: 'https://my-lobe.example.com',
      pathname: '/acme/chat',
      search: '?topic=1',
    } as Location);

    const { result } = renderHook(() => useLobeBaseOAuth());

    await act(async () => {
      await result.current.connect();
    });

    expect(assignMock).toHaveBeenCalledTimes(1);
    const redirectedUrl = new URL(assignMock.mock.calls[0][0]);
    const state = redirectedUrl.searchParams.get('state')!;
    expect(consumeLobeBaseRedirectTx(state)).toMatchObject({
      callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
      returnPath: '/acme/chat?topic=1',
      state,
      workspaceId: 'ws_team_1',
    });
  });
});
