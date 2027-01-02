import type { DataSyncConfig } from '@lobechat/electron-client-ipc';
import { BrowserWindow, shell } from 'electron';
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import AuthCtr from '../AuthCtr';
import RemoteServerConfigCtr from '../RemoteServerConfigCtr';

const createCloudAuthConfig = (): DataSyncConfig => ({
  active: false,
  storageMode: 'cloud',
});

const createTokenResponse = () => ({
  status: 200,
  ok: true,
  json: () =>
    Promise.resolve({
      access_token: 'new-access-token',
      refresh_token: 'new-refresh-token',
      expires_in: 3600,
    }),
  text: () => Promise.resolve('mock response'),
  clone: () => ({
    json: () =>
      Promise.resolve({
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
        expires_in: 3600,
      }),
  }),
});

const createAuthCodeResponse = () => ({
  status: 200,
  ok: true,
  json: () =>
    Promise.resolve({
      success: true,
      data: {
        payload: {
          code: 'mock-auth-code',
          state: 'mock-random-2', // Second randomBytes call is for state
        },
      },
    }),
  text: () => Promise.resolve('mock response'),
});

const createMissingAuthResponse = () => ({
  status: 404,
  ok: false,
});

const { ipcMainHandleMock } = vi.hoisted(() => ({
  ipcMainHandleMock: vi.fn(),
}));

// Mock electron
vi.mock('electron', () => ({
  app: {
    getVersion: vi.fn(() => '1.2.3'),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
  ipcMain: {
    handle: ipcMainHandleMock,
  },
  net: {
    fetch: vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      global.fetch(input as any, init as any),
    ),
  },
  shell: {
    openExternal: vi.fn().mockResolvedValue(undefined),
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((str: string) => Buffer.from(str)),
    decryptString: vi.fn((buffer: Buffer) => buffer.toString()),
  },
}));

// Mock platform detection
vi.mock('@/utils/platform', () => ({
  macOS: vi.fn(() => false),
  windows: vi.fn(() => false),
  linux: vi.fn(() => false),
}));

// Mock OFFICIAL_CLOUD_SERVER
vi.mock('@/const/env', () => ({
  OFFICIAL_CLOUD_SERVER: 'https://lobehub-cloud.com',
  isMac: false,
  isWindows: false,
  isLinux: false,
  isDev: false,
}));

// Mock crypto
let randomBytesCounter = 0;
vi.mock('node:crypto', () => ({
  default: {
    randomBytes: vi.fn((_size: number) => {
      randomBytesCounter++;
      return {
        toString: vi.fn(() => `mock-random-${randomBytesCounter}`),
      };
    }),
    subtle: {
      digest: vi.fn(() => Promise.resolve(new ArrayBuffer(32))),
    },
  },
}));

// Create mock App and RemoteServerConfigCtr
const mockRemoteServerConfigCtr = {
  clearTokens: vi.fn().mockResolvedValue(undefined),
  getAccessToken: vi.fn().mockResolvedValue('mock-access-token'),
  getLastTokenRefreshAt: vi.fn().mockReturnValue(Date.now()),
  getRemoteServerConfig: vi.fn().mockResolvedValue({ active: true, storageMode: 'cloud' }),
  getRemoteServerUrl: vi.fn().mockImplementation(async (config?: DataSyncConfig) => {
    if (config?.storageMode === 'selfHost') {
      return config.remoteServerUrl || 'https://mock-server.com';
    }
    return 'https://lobehub-cloud.com'; // OFFICIAL_CLOUD_SERVER
  }),
  getTokenExpiresAt: vi.fn().mockReturnValue(Date.now() + 3600000),
  isNonRetryableError: vi.fn().mockReturnValue(false),
  isRemoteServerConfigured: vi.fn().mockResolvedValue(true),
  isTokenExpiringSoon: vi.fn().mockReturnValue(false),
  refreshAccessToken: vi.fn().mockResolvedValue({ success: true }),
  saveTokens: vi.fn().mockResolvedValue(undefined),
  setRemoteServerConfig: vi.fn().mockResolvedValue(true),
} as unknown as RemoteServerConfigCtr;

const mockApp = {
  getController: vi.fn((ControllerClass) => {
    if (ControllerClass === RemoteServerConfigCtr) {
      return mockRemoteServerConfigCtr;
    }
    return null;
  }),
  getService: vi.fn(() => null),
} as unknown as App;

describe('AuthCtr', () => {
  let authCtr: AuthCtr;
  let mockFetch: Mock<(...args: any[]) => Promise<any>>;
  let mockWindow: any;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    ipcMainHandleMock.mockClear();
    randomBytesCounter = 0; // Reset counter for each test

    // Reset shell.openExternal to default successful behavior
    vi.mocked(shell.openExternal).mockResolvedValue(undefined);

    // Create fresh instance for each test
    authCtr = new AuthCtr(mockApp);

    // Mock global fetch
    mockFetch = vi.fn();
    global.fetch = mockFetch;

    // Mock BrowserWindow with send spy
    mockWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn(),
      },
    };
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([mockWindow]);
  });

  afterEach(() => {
    // Stop polling before restoring the real clock.
    authCtr?.cleanup?.();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  describe('Basic functionality', () => {
    describe('requestAuthorization', () => {
      it('should generate PKCE parameters and open authorization URL', async () => {
        const config: DataSyncConfig = createCloudAuthConfig();

        mockFetch.mockResolvedValue(createMissingAuthResponse());

        const result = await authCtr.requestAuthorization(config);

        // Verify success response
        expect(result).toEqual({ success: true });

        // Verify shell.openExternal was called with correct URL
        expect(shell.openExternal).toHaveBeenCalledWith(
          expect.stringContaining('https://lobehub-cloud.com/oidc/auth'),
        );

        // Verify URL contains required parameters
        const authUrl = vi.mocked(shell.openExternal).mock.calls[0][0];
        expect(authUrl).toContain('client_id=lobehub-desktop');
        expect(authUrl).toContain('response_type=code');
        expect(authUrl).toContain('code_challenge_method=S256');
        expect(authUrl).toContain('scope=profile%20email%20offline_access');
      });

      it('should start polling after authorization request', async () => {
        const config: DataSyncConfig = createCloudAuthConfig();

        mockFetch.mockResolvedValue(createMissingAuthResponse());

        const result = await authCtr.requestAuthorization(config);
        expect(result.success).toBe(true);

        // Wait a bit for polling to start
        await vi.advanceTimersByTimeAsync(3500);

        // Verify fetch was called for polling
        const pollingCalls = mockFetch.mock.calls.filter((call) =>
          (call[0] as string).includes('/oidc/handoff'),
        );
        expect(pollingCalls.length).toBeGreaterThan(0);
        expect(pollingCalls[0][1]).toEqual(
          expect.objectContaining({
            headers: expect.objectContaining({ 'User-Agent': 'LobeHub Desktop/1.2.3' }),
          }),
        );
      });

      it('should use self-hosted server URL when storageMode is selfHost', async () => {
        const config: DataSyncConfig = {
          active: false,
          storageMode: 'selfHost',
          remoteServerUrl: 'https://my-custom-server.com',
        };

        mockFetch.mockResolvedValue(createMissingAuthResponse());

        await authCtr.requestAuthorization(config);

        // Verify shell.openExternal was called with custom URL
        expect(shell.openExternal).toHaveBeenCalledWith(
          expect.stringContaining('https://my-custom-server.com/oidc/auth'),
        );
      });

      it('signs in at the address that the server names, and collects the code from the server', async () => {
        mockFetch.mockImplementation(async (url: string) => {
          const { pathname } = new URL(url);
          if (pathname.endsWith('/config.getGlobalConfig'))
            return Response.json({
              result: { data: { json: { serverConfig: { oidcPublicUrl: 'https://id.test' } } } },
            });
          return pathname === '/oidc/handoff' ? createAuthCodeResponse() : createTokenResponse();
        });

        await authCtr.requestAuthorization(createCloudAuthConfig());
        await vi.advanceTimersByTimeAsync(3500);

        const authUrl = new URL(vi.mocked(shell.openExternal).mock.calls[0][0]);
        expect(authUrl.origin + authUrl.pathname).toBe('https://id.test/auth');
        expect(authUrl.searchParams.get('redirect_uri')).toBe(
          'https://lobehub-cloud.com/oidc/callback/desktop',
        );
        const asked = mockFetch.mock.calls.map(([url]) => (url as string).split('?')[0]);
        expect(asked).toContain('https://lobehub-cloud.com/oidc/handoff');
        expect(asked).toContain('https://id.test/token');
        expect(asked).not.toContain('https://lobehub-cloud.com/oidc/token');
      });

      it('should handle authorization request error gracefully', async () => {
        const config: DataSyncConfig = createCloudAuthConfig();

        vi.mocked(shell.openExternal).mockRejectedValue(new Error('Failed to open browser'));

        const result = await authCtr.requestAuthorization(config);

        expect(result.success).toBe(false);
        expect(result.error).toContain('Failed to open browser');
      });
    });

    describe('polling mechanism', () => {
      it('should poll every 3 seconds', async () => {
        const config: DataSyncConfig = createCloudAuthConfig();

        mockFetch.mockResolvedValue(createMissingAuthResponse());

        await authCtr.requestAuthorization(config);

        // Wait for first poll
        await vi.advanceTimersByTimeAsync(3100);

        const firstCallCount = mockFetch.mock.calls.filter((call) =>
          (call[0] as string).includes('/oidc/handoff'),
        ).length;
        expect(firstCallCount).toBeGreaterThanOrEqual(1);

        // Wait for second poll
        await vi.advanceTimersByTimeAsync(3000);

        const secondCallCount = mockFetch.mock.calls.filter((call) =>
          (call[0] as string).includes('/oidc/handoff'),
        ).length;
        expect(secondCallCount).toBeGreaterThanOrEqual(2);
      });

      it('should stop polling when credentials are received', async () => {
        const config: DataSyncConfig = createCloudAuthConfig();

        let pollCount = 0;
        mockFetch.mockImplementation((url: string) => {
          const urlObj = new URL(url);

          // Return success on third poll
          if (urlObj.pathname.includes('/oidc/handoff')) {
            pollCount++;
            if (pollCount >= 3) {
              return Promise.resolve(createAuthCodeResponse());
            }
          }

          // Token exchange endpoint
          if (urlObj.pathname.includes('/oidc/token')) {
            return Promise.resolve(createTokenResponse());
          }

          return Promise.resolve(createMissingAuthResponse());
        });

        await authCtr.requestAuthorization(config);

        // Wait for polling to complete
        await vi.advanceTimersByTimeAsync(10000);

        const pollCountBefore = pollCount;

        // Wait more time and verify no more polling
        await vi.advanceTimersByTimeAsync(3500);
        expect(pollCount).toBe(pollCountBefore);
      });

      it('should broadcast authorizationSuccessful when credentials are exchanged', async () => {
        const config: DataSyncConfig = createCloudAuthConfig();

        mockFetch.mockImplementation((url: string) => {
          const urlObj = new URL(url);

          if (urlObj.pathname.includes('/oidc/handoff')) {
            return Promise.resolve(createAuthCodeResponse());
          }

          if (urlObj.pathname.includes('/oidc/token')) {
            return Promise.resolve(createTokenResponse());
          }

          return Promise.resolve({ status: 404, ok: false });
        });

        await authCtr.requestAuthorization(config);

        // Wait for polling to complete and token exchange
        await vi.advanceTimersByTimeAsync(4000);

        // Verify authorizationSuccessful was broadcast
        expect(mockWindow.webContents.send).toHaveBeenCalledWith('authorizationSuccessful');
      });

      it("replaces the previous login's gateway connection instead of joining it", async () => {
        const gatewaySrv = {
          connect: vi.fn().mockResolvedValue({ success: true }),
          restart: vi.fn().mockResolvedValue({ success: true }),
        };
        vi.mocked(mockApp.getService).mockReturnValue(gatewaySrv as any);
        const tokens = { access_token: 'new-access-token', expires_in: 3600, refresh_token: 'r' };
        mockFetch.mockImplementation((url: string) => {
          const { pathname } = new URL(url);
          if (pathname.includes('/oidc/handoff'))
            return Promise.resolve({
              json: () =>
                Promise.resolve({
                  data: { payload: { code: 'mock-auth-code', state: 'mock-random-2' } },
                  success: true,
                }),
              ok: true,
              status: 200,
            });
          if (pathname.includes('/oidc/token'))
            return Promise.resolve({
              clone: () => ({ json: () => Promise.resolve(tokens) }),
              ok: true,
              status: 200,
            });
          return Promise.resolve({ ok: false, status: 404 });
        });

        try {
          await authCtr.requestAuthorization({ active: false, storageMode: 'cloud' });
          await vi.advanceTimersByTimeAsync(4000);
        } finally {
          vi.mocked(mockApp.getService).mockReturnValue(null);
        }

        // A still-connected socket of the previous account would otherwise
        // satisfy `connect()` and survive the sign-in.
        expect(gatewaySrv.restart).toHaveBeenCalledTimes(1);
        expect(gatewaySrv.connect).not.toHaveBeenCalled();
      });

      it('should validate state parameter and reject mismatched state', async () => {
        const config: DataSyncConfig = createCloudAuthConfig();

        mockFetch.mockImplementation((url: string) => {
          const urlObj = new URL(url);

          if (urlObj.pathname.includes('/oidc/handoff')) {
            return Promise.resolve({
              status: 200,
              ok: true,
              json: () =>
                Promise.resolve({
                  success: true,
                  data: {
                    payload: {
                      code: 'mock-auth-code',
                      state: 'wrong-state', // Mismatched state
                    },
                  },
                }),
            });
          }

          return Promise.resolve({ status: 404, ok: false });
        });

        await authCtr.requestAuthorization(config);

        // Wait for polling and state validation
        await vi.advanceTimersByTimeAsync(4000);

        // Verify authorizationFailed was broadcast with state error
        expect(mockWindow.webContents.send).toHaveBeenCalledWith('authorizationFailed', {
          error: 'Invalid state parameter',
        });
      });
    });

    describe('token refresh', () => {
      it('should start auto-refresh after successful authorization', async () => {
        const config: DataSyncConfig = createCloudAuthConfig();

        mockFetch.mockImplementation((url: string) => {
          const urlObj = new URL(url);

          if (urlObj.pathname.includes('/oidc/handoff')) {
            return Promise.resolve(createAuthCodeResponse());
          }

          if (urlObj.pathname.includes('/oidc/token')) {
            return Promise.resolve(createTokenResponse());
          }

          return Promise.resolve({ status: 404, ok: false });
        });

        await authCtr.requestAuthorization(config);

        // Wait for polling and token exchange
        await vi.advanceTimersByTimeAsync(4000);

        // Verify saveTokens was called
        expect(mockRemoteServerConfigCtr.saveTokens).toHaveBeenCalledWith(
          'new-access-token',
          'new-refresh-token',
          3600,
        );

        // Verify remote server was set to active
        expect(mockRemoteServerConfigCtr.setRemoteServerConfig).toHaveBeenCalledWith({
          active: true,
        });
      });
    });
  });

  describe('Scenario: Authorization Timeout and Retry', () => {
    it('Step 1: User requests authorization but does not complete it within 5 minutes', async () => {
      const config: DataSyncConfig = createCloudAuthConfig();

      // Mock: User never completes authorization, so polling always returns 404
      mockFetch.mockResolvedValue(createMissingAuthResponse());

      // User clicks "Connect to Cloud" button
      await authCtr.requestAuthorization(config);

      // Wait for some polling to happen
      await vi.advanceTimersByTimeAsync(10000);

      const handoffCallsBeforeTimeout = mockFetch.mock.calls.filter((call) =>
        (call[0] as string).includes('/oidc/handoff'),
      ).length;
      expect(handoffCallsBeforeTimeout).toBeGreaterThan(0);

      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(mockWindow.webContents.send).toHaveBeenCalledWith('authorizationFailed', {
        error: 'Authorization timed out',
      });
      const callsAtTimeout = mockFetch.mock.calls.length;
      await vi.advanceTimersByTimeAsync(6000);
      expect(mockFetch).toHaveBeenCalledTimes(callsAtTimeout);
    });

    it('Step 2: User clicks retry button after previous attempt', async () => {
      const config: DataSyncConfig = createCloudAuthConfig();

      mockFetch.mockResolvedValue(createMissingAuthResponse());

      // First attempt
      await authCtr.requestAuthorization(config);
      await vi.advanceTimersByTimeAsync(3500);

      // Reset mock to track retry
      mockFetch.mockClear();

      // User clicks retry button - should start fresh authorization
      await authCtr.requestAuthorization(config);

      // Verify: New polling started
      await vi.advanceTimersByTimeAsync(3500);

      const handoffCalls = mockFetch.mock.calls.filter((call) =>
        (call[0] as string).includes('/oidc/handoff'),
      );
      expect(handoffCalls.length).toBeGreaterThan(0);
    });

    it('Step 3: Retry generates new state parameter (not reusing old state)', async () => {
      const config: DataSyncConfig = createCloudAuthConfig();

      const capturedStates: string[] = [];

      mockFetch.mockImplementation((url: string) => {
        const urlObj = new URL(url);
        const stateParam = urlObj.searchParams.get('id');
        if (stateParam && !capturedStates.includes(stateParam)) {
          capturedStates.push(stateParam);
        }
        return Promise.resolve({ status: 404, ok: false });
      });

      // First authorization attempt
      await authCtr.requestAuthorization(config);
      await vi.advanceTimersByTimeAsync(3500);
      const firstState = capturedStates[0];

      // Clear for second attempt tracking
      const firstAttemptStates = [...capturedStates];
      capturedStates.length = 0;

      // Retry - should generate NEW state
      await authCtr.requestAuthorization(config);
      await vi.advanceTimersByTimeAsync(3500);
      const secondState = capturedStates[0];

      // CRITICAL: States must be different
      expect(firstState).toBeDefined();
      expect(secondState).toBeDefined();
      expect(secondState).not.toBe(firstState);
      expect(firstAttemptStates).not.toContain(secondState);
    });

    it('Step 4: User completes authorization on retry successfully', async () => {
      const config: DataSyncConfig = createCloudAuthConfig();

      // First attempt - incomplete
      mockFetch.mockResolvedValue({ status: 404, ok: false });
      await authCtr.requestAuthorization(config);
      await vi.advanceTimersByTimeAsync(3500);

      // Second attempt - user completes it this time
      mockFetch.mockImplementation((url: string) => {
        const urlObj = new URL(url);

        // Handoff returns credentials immediately
        if (urlObj.pathname.includes('/oidc/handoff')) {
          return Promise.resolve({
            status: 200,
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  payload: {
                    code: 'authorization-code',
                    state: 'mock-random-4', // Matches second request's state (3rd and 4th randomBytes calls)
                  },
                },
              }),
            text: () => Promise.resolve('mock response'),
          });
        }

        // Token exchange succeeds
        if (urlObj.pathname.includes('/oidc/token')) {
          return Promise.resolve({
            status: 200,
            ok: true,
            json: () =>
              Promise.resolve({
                access_token: 'access-token',
                refresh_token: 'refresh-token',
                expires_in: 3600,
              }),
            text: () => Promise.resolve('mock response'),
            clone: () => ({
              json: () =>
                Promise.resolve({
                  access_token: 'access-token',
                  refresh_token: 'refresh-token',
                  expires_in: 3600,
                }),
            }),
          });
        }

        return Promise.resolve({ status: 404, ok: false });
      });

      await authCtr.requestAuthorization(config);

      // Wait longer for polling and token exchange
      await vi.advanceTimersByTimeAsync(4000);

      // Verify: Success message shown
      const successCall = mockWindow.webContents.send.mock.calls.find(
        (call: any[]) => call[0] === 'authorizationSuccessful',
      );
      expect(successCall).toBeDefined();

      // Verify: Tokens saved
      expect(mockRemoteServerConfigCtr.saveTokens).toHaveBeenCalled();
    });

    it('Edge case: Rapid retry clicks should not create multiple polling intervals', async () => {
      const config: DataSyncConfig = createCloudAuthConfig();

      mockFetch.mockResolvedValue({ status: 404, ok: false });

      // User rapidly clicks retry multiple times
      await authCtr.requestAuthorization(config);
      await authCtr.requestAuthorization(config);
      await authCtr.requestAuthorization(config);

      // Wait for some polling to happen
      await vi.advanceTimersByTimeAsync(9000);

      // Count handoff requests
      const handoffCalls = mockFetch.mock.calls.filter((call) =>
        (call[0] as string).includes('/oidc/handoff'),
      );

      // Exactly one active interval: one request per 3 seconds.
      expect(handoffCalls).toHaveLength(3);
    });
  });

  describe('Local Network privacy (macOS)', () => {
    const platform = process.platform;
    const lanConfig: DataSyncConfig = {
      active: false,
      remoteServerUrl: 'http://10.0.0.85:3060',
      storageMode: 'selfHost',
    };

    beforeEach(() => Object.defineProperty(process, 'platform', { value: 'darwin' }));
    afterEach(() => Object.defineProperty(process, 'platform', { value: platform }));

    it("stops before the browser when macOS keeps LobeHub off the server's network", async () => {
      mockFetch.mockRejectedValue(new Error('net::ERR_ADDRESS_UNREACHABLE'));

      const result = await authCtr.requestAuthorization(lanConfig);

      expect(result).toEqual({ error: 'local_network_denied', success: false });
      expect(shell.openExternal).not.toHaveBeenCalled();
      expect(mockWindow.webContents.send).toHaveBeenCalledWith('authorizationFailed', {
        error: 'local_network_denied',
      });
    });

    it('stops waiting when macOS blocks the server during sign-in', async () => {
      let blocked = false;
      mockFetch.mockImplementation(async () => {
        if (blocked) throw new Error('net::ERR_ADDRESS_UNREACHABLE');
        return createMissingAuthResponse();
      });

      await authCtr.requestAuthorization(lanConfig);
      expect(shell.openExternal).toHaveBeenCalled();
      blocked = true;
      await vi.advanceTimersByTimeAsync(3500);

      expect(mockWindow.webContents.send).toHaveBeenCalledWith('authorizationFailed', {
        error: 'local_network_denied',
      });
      const polls = mockFetch.mock.calls.length;
      await vi.advanceTimersByTimeAsync(9000);
      expect(mockFetch.mock.calls.length).toBe(polls);
    });

    it('signs in to a public server as before', async () => {
      mockFetch.mockResolvedValue(createMissingAuthResponse());

      const result = await authCtr.requestAuthorization({
        ...lanConfig,
        remoteServerUrl: 'https://lobe.example.com',
      });

      expect(result).toEqual({ success: true });
    });
  });

  describe('Proactive Token Refresh', () => {
    beforeEach(() => {
      vi.mocked(mockRemoteServerConfigCtr.getRemoteServerConfig).mockResolvedValue({
        active: true,
        remoteServerUrl: 'https://lobehub-cloud.com',
        storageMode: 'cloud',
      });
      vi.mocked(mockRemoteServerConfigCtr.isRemoteServerConfigured).mockResolvedValue(true);
      vi.mocked(mockRemoteServerConfigCtr.getAccessToken).mockResolvedValue('mock-access-token');
      vi.mocked(mockRemoteServerConfigCtr.getTokenExpiresAt).mockReturnValue(
        Date.now() + 7 * 24 * 60 * 60 * 1000, // Token valid for 7 days
      );
      vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(false);
      vi.mocked(mockRemoteServerConfigCtr.refreshAccessToken).mockResolvedValue({ success: true });
      vi.mocked(mockRemoteServerConfigCtr.isNonRetryableError).mockReturnValue(false);
    });

    describe('onAppActivate', () => {
      it('should refresh token when it is expiring soon', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(true);

        await authCtr.onAppActivate();

        expect(mockRemoteServerConfigCtr.refreshAccessToken).toHaveBeenCalled();
        expect(mockWindow.webContents.send).toHaveBeenCalledWith('tokenRefreshed');
      });

      it('should NOT refresh token when it is not expiring soon', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(false);

        await authCtr.onAppActivate();

        expect(mockRemoteServerConfigCtr.refreshAccessToken).not.toHaveBeenCalled();
      });

      it('should check expiry with a small buffer, not the 24h default', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(false);

        await authCtr.onAppActivate();

        const [buffer] = vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mock.calls[0];
        expect(buffer).toBeGreaterThan(0);
        expect(buffer).toBeLessThanOrEqual(60 * 60 * 1000);
      });

      it('should skip refresh when remote server is not active', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isRemoteServerConfigured).mockResolvedValue(false);
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(true);

        await authCtr.onAppActivate();

        expect(mockRemoteServerConfigCtr.refreshAccessToken).not.toHaveBeenCalled();
      });

      it('should skip refresh when no access token exists', async () => {
        vi.mocked(mockRemoteServerConfigCtr.getAccessToken).mockResolvedValue(null);
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(true);

        await authCtr.onAppActivate();

        expect(mockRemoteServerConfigCtr.refreshAccessToken).not.toHaveBeenCalled();
      });

      it('should clear tokens and require re-auth on non-retryable error', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(true);
        vi.mocked(mockRemoteServerConfigCtr.refreshAccessToken).mockResolvedValue({
          error: 'invalid_grant',
          success: false,
        });
        vi.mocked(mockRemoteServerConfigCtr.isNonRetryableError).mockReturnValue(true);

        await authCtr.onAppActivate();

        expect(mockRemoteServerConfigCtr.clearTokens).toHaveBeenCalled();
        expect(mockRemoteServerConfigCtr.setRemoteServerConfig).toHaveBeenCalledWith({
          active: false,
        });
        expect(mockWindow.webContents.send).toHaveBeenCalledWith(
          'authorizationRequired',
          expect.objectContaining({
            reason: expect.stringContaining('startup:non_retryable'),
          }),
        );
      });

      it('should preserve tokens on transient error', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(true);
        vi.mocked(mockRemoteServerConfigCtr.refreshAccessToken).mockResolvedValue({
          error: 'network_error',
          success: false,
        });
        vi.mocked(mockRemoteServerConfigCtr.isNonRetryableError).mockReturnValue(false);

        await authCtr.onAppActivate();

        expect(mockRemoteServerConfigCtr.clearTokens).not.toHaveBeenCalled();
      });
    });

    describe('afterAppReady (initializeAutoRefresh)', () => {
      it('should proactively refresh on startup when token is expiring soon', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(true);

        authCtr.afterAppReady();
        await vi.advanceTimersByTimeAsync(100);

        expect(mockRemoteServerConfigCtr.refreshAccessToken).toHaveBeenCalled();
      });

      it('should NOT refresh on startup when token is not expiring soon', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(false);

        authCtr.afterAppReady();
        await vi.advanceTimersByTimeAsync(100);

        expect(mockRemoteServerConfigCtr.refreshAccessToken).not.toHaveBeenCalled();
      });

      it('should check expiry with a small buffer, not the 24h default', async () => {
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(false);

        authCtr.afterAppReady();
        await vi.advanceTimersByTimeAsync(100);

        const [buffer] = vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mock.calls[0];
        expect(buffer).toBeGreaterThan(0);
        expect(buffer).toBeLessThanOrEqual(60 * 60 * 1000);
      });

      it('should skip initialization when no access token exists', async () => {
        vi.mocked(mockRemoteServerConfigCtr.getAccessToken).mockResolvedValue(null);
        vi.mocked(mockRemoteServerConfigCtr.isTokenExpiringSoon).mockReturnValue(true);

        authCtr.afterAppReady();
        await vi.advanceTimersByTimeAsync(100);

        expect(mockRemoteServerConfigCtr.refreshAccessToken).not.toHaveBeenCalled();
      });
    });
  });
});
