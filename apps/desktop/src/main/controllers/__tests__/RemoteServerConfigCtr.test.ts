import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { DataSyncConfig } from '@lobechat/electron-client-ipc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import RemoteServerConfigCtr from '../RemoteServerConfigCtr';

const { appSignInMock, ipcMainHandleMock, mockFetch } = vi.hoisted(() => ({
  appSignInMock: {
    refreshAppSignIn: vi.fn(async () => {}),
    withdrawAppSignIn: vi.fn(async () => {}),
  },
  ipcMainHandleMock: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock('@/modules/cliEmbedding/appSignInFile', () => appSignInMock);

vi.mock('@/utils/net-fetch', () => ({
  netFetch: mockFetch,
}));

// Mock electron
vi.mock('electron', () => ({
  app: {
    getVersion: vi.fn(() => '1.2.3'),
  },
  ipcMain: {
    handle: ipcMainHandleMock,
  },
  safeStorage: {
    decryptString: vi.fn((buffer: Buffer) => buffer.toString()),
    encryptString: vi.fn((str: string) => Buffer.from(str)),
    isEncryptionAvailable: vi.fn(() => true),
  },
}));

// Mock @/const/env
const env = vi.hoisted(() => ({ isDev: false }));
vi.mock('@/const/env', () => ({
  get isDev() {
    return env.isDev;
  },
  OFFICIAL_CLOUD_SERVER: 'https://cloud.lobehub.com',
}));

// Mock storeManager
const mockStoreManager = {
  delete: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
};

const mockBrowserManager = {
  broadcastToAllWindows: vi.fn(),
};

const mockGatewayConnectionSrv = {
  disconnect: vi.fn().mockResolvedValue({ success: true }),
  updatePersonalToken: vi.fn(),
};

const mockApp = {
  browserManager: mockBrowserManager,
  getController: vi.fn(),
  getService: vi.fn().mockReturnValue(mockGatewayConnectionSrv),
  storeManager: mockStoreManager,
} as unknown as App;

describe('RemoteServerConfigCtr', () => {
  let controller: RemoteServerConfigCtr;

  beforeEach(() => {
    vi.clearAllMocks();
    ipcMainHandleMock.mockClear();
    mockStoreManager.get.mockReturnValue({
      active: false,
      storageMode: 'cloud',
    });
    controller = new RemoteServerConfigCtr(mockApp);
  });

  describe('getRemoteServerConfig', () => {
    it('should return stored configuration', async () => {
      const config: DataSyncConfig = {
        active: true,
        remoteServerUrl: 'https://my-server.com',
        storageMode: 'selfHost',
      };
      mockStoreManager.get.mockReturnValue(config);

      const result = await controller.getRemoteServerConfig();

      expect(result).toEqual(config);
      expect(mockStoreManager.get).toHaveBeenCalledWith('dataSyncConfig');
    });
  });

  describe('setRemoteServerConfig', () => {
    it('should update configuration', async () => {
      const prevConfig: DataSyncConfig = {
        active: false,
        storageMode: 'cloud',
      };
      mockStoreManager.get.mockReturnValue(prevConfig);

      const newConfig: Partial<DataSyncConfig> = {
        active: true,
        remoteServerUrl: 'https://my-server.com',
        storageMode: 'selfHost',
      };

      const result = await controller.setRemoteServerConfig(newConfig);

      expect(result).toBe(true);
      expect(mockStoreManager.set).toHaveBeenCalledWith('dataSyncConfig', {
        ...prevConfig,
        ...newConfig,
      });
    });

    it('closes the device gateway connection when switching to another server', async () => {
      mockStoreManager.get.mockReturnValue({
        active: true,
        remoteServerUrl: 'https://a.example.com',
        storageMode: 'selfHost',
      });

      await controller.setRemoteServerConfig({
        active: false,
        remoteServerUrl: 'https://b.example.com',
        storageMode: 'selfHost',
      });

      expect(mockGatewayConnectionSrv.disconnect).toHaveBeenCalledTimes(1);
    });

    it('closes the device gateway connection when the login is deactivated', async () => {
      mockStoreManager.get.mockReturnValue({ active: true, storageMode: 'cloud' });

      await controller.setRemoteServerConfig({ active: false });

      expect(mockGatewayConnectionSrv.disconnect).toHaveBeenCalledTimes(1);
    });

    it('keeps the connection when re-activating the same server after sign-in', async () => {
      mockStoreManager.get.mockReturnValue({
        active: false,
        remoteServerUrl: 'https://a.example.com',
        storageMode: 'selfHost',
      });

      await controller.setRemoteServerConfig({ active: true });

      expect(mockGatewayConnectionSrv.disconnect).not.toHaveBeenCalled();
    });
  });

  describe('legacy local configuration', () => {
    let storedConfig: unknown;

    beforeEach(() => {
      storedConfig = { active: false, storageMode: 'local' };
      mockStoreManager.get.mockImplementation((key: string) =>
        key === 'dataSyncConfig' ? structuredClone(storedConfig) : undefined,
      );
      mockStoreManager.set.mockImplementation((key: string, value: unknown) => {
        if (key === 'dataSyncConfig') storedConfig = structuredClone(value);
      });
    });

    afterEach(() => {
      mockStoreManager.get.mockReset();
      mockStoreManager.set.mockReset();
    });

    it('reads legacy configuration as cloud without changing the stored configuration', async () => {
      expect(await controller.getRemoteServerConfig()).toEqual({
        active: false,
        remoteServerUrl: 'https://cloud.lobehub.com',
        storageMode: 'cloud',
      });
      expect(storedConfig).toEqual({ active: false, storageMode: 'local' });
      expect(mockStoreManager.set).not.toHaveBeenCalled();
    });

    it.each([true, false])(
      'resolves the cloud URL without writing configuration (explicit config: %s)',
      async (explicitConfig) => {
        const config = mockStoreManager.get('dataSyncConfig');
        expect(await controller.getRemoteServerUrl(explicitConfig ? config : undefined)).toBe(
          'https://cloud.lobehub.com',
        );
        expect(storedConfig).toEqual({ active: false, storageMode: 'local' });
        expect(mockStoreManager.set).not.toHaveBeenCalled();
      },
    );

    it('keeps activation persisted when comparing the previous server URL', async () => {
      expect(await controller.setRemoteServerConfig({ active: true })).toBe(true);

      expect(storedConfig).toEqual({
        active: true,
        remoteServerUrl: 'https://cloud.lobehub.com',
        storageMode: 'cloud',
      });
      expect(mockStoreManager.set).toHaveBeenCalledTimes(1);
      expect(mockGatewayConnectionSrv.disconnect).not.toHaveBeenCalled();
    });

    it('keeps the new self-hosted server persisted and disconnects the previous gateway', async () => {
      expect(
        await controller.setRemoteServerConfig({
          active: true,
          remoteServerUrl: 'https://new.example.com',
          storageMode: 'selfHost',
        }),
      ).toBe(true);

      expect(storedConfig).toEqual({
        active: true,
        remoteServerUrl: 'https://new.example.com',
        storageMode: 'selfHost',
      });
      expect(mockStoreManager.set).toHaveBeenCalledTimes(1);
      expect(mockGatewayConnectionSrv.disconnect).toHaveBeenCalledTimes(1);
    });

    it('keeps deactivation persisted and disconnects the previous gateway', async () => {
      storedConfig = { active: true, storageMode: 'local' };
      expect(await controller.setRemoteServerConfig({ active: false })).toBe(true);

      expect(storedConfig).toEqual({
        active: false,
        remoteServerUrl: 'https://cloud.lobehub.com',
        storageMode: 'cloud',
      });
      expect(mockStoreManager.set).toHaveBeenCalledTimes(1);
      expect(mockGatewayConnectionSrv.disconnect).toHaveBeenCalledTimes(1);
    });
  });

  describe('clearRemoteServerConfig', () => {
    it('should clear configuration and tokens', async () => {
      const result = await controller.clearRemoteServerConfig();

      expect(result).toBe(true);
      expect(mockStoreManager.set).toHaveBeenCalledWith('dataSyncConfig', {
        active: false,
        storageMode: 'cloud',
      });
      expect(mockStoreManager.delete).toHaveBeenCalledWith('encryptedTokens');
    });
  });

  describe('saveTokens', () => {
    it('should save encrypted tokens with expiration', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);

      await controller.saveTokens('access-token', 'refresh-token', 3600);

      expect(safeStorage.encryptString).toHaveBeenCalledWith('access-token');
      expect(safeStorage.encryptString).toHaveBeenCalledWith('refresh-token');
      expect(mockStoreManager.set).toHaveBeenCalledWith(
        'encryptedTokens',
        expect.objectContaining({
          accessToken: expect.any(String),
          expiresAt: expect.any(Number),
          refreshToken: expect.any(String),
        }),
      );
    });

    it('should save tokens without expiration', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);

      await controller.saveTokens('access-token', 'refresh-token');

      expect(mockStoreManager.set).toHaveBeenCalledWith(
        'encryptedTokens',
        expect.objectContaining({
          accessToken: expect.any(String),
          expiresAt: undefined,
          refreshToken: expect.any(String),
        }),
      );
    });

    it('should save unencrypted tokens when encryption is not available', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false);

      await controller.saveTokens('access-token', 'refresh-token', 3600);

      expect(safeStorage.encryptString).not.toHaveBeenCalled();
      expect(mockStoreManager.set).toHaveBeenCalledWith(
        'encryptedTokens',
        expect.objectContaining({
          accessToken: 'access-token',
          refreshToken: 'refresh-token',
        }),
      );
    });
  });

  describe('getDesktopBootstrapIdentity', () => {
    const createAccessToken = (sub: string) =>
      ['header', Buffer.from(JSON.stringify({ sub })).toString('base64url'), 'signature'].join('.');

    it('returns the OIDC subject without requesting full user state', async () => {
      await controller.saveTokens(createAccessToken('user-bootstrap'), 'refresh-token');

      expect(controller.getDesktopBootstrapIdentity()).toEqual({
        isIdentityResolved: true,
        userId: 'user-bootstrap',
      });
    });

    it('resolves to signed-out when no encrypted token exists', () => {
      expect(controller.getDesktopBootstrapIdentity()).toEqual({ isIdentityResolved: true });
    });

    it('keeps the cache scope untrusted when the stored token cannot identify a subject', async () => {
      await controller.saveTokens('not-a-jwt', 'refresh-token');

      expect(controller.getDesktopBootstrapIdentity()).toEqual({ isIdentityResolved: false });
    });
  });

  describe('getAccessToken', () => {
    it('should return decrypted access token', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);

      // First save a token
      await controller.saveTokens('test-access-token', 'test-refresh-token');

      const result = await controller.getAccessToken();

      expect(result).toBe('test-access-token');
    });

    it('should load token from store if not in memory', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
      vi.mocked(safeStorage.decryptString).mockReturnValue('stored-access-token');

      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'encryptedTokens') {
          return {
            accessToken: Buffer.from('stored-access-token').toString('base64'),
            refreshToken: Buffer.from('stored-refresh-token').toString('base64'),
          };
        }
        return { active: false, storageMode: 'cloud' };
      });

      // Create new controller to test loading from store
      const newController = new RemoteServerConfigCtr(mockApp);
      const result = await newController.getAccessToken();

      expect(result).toBe('stored-access-token');
    });

    it('should return null when no token exists', async () => {
      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'encryptedTokens') {
          return null;
        }
        return { active: false, storageMode: 'cloud' };
      });

      const newController = new RemoteServerConfigCtr(mockApp);
      const result = await newController.getAccessToken();

      expect(result).toBeNull();
    });

    it('should return raw token when encryption is not available', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false);

      await controller.saveTokens('raw-access-token', 'raw-refresh-token');
      const result = await controller.getAccessToken();

      expect(result).toBe('raw-access-token');
    });

    it('should return null on decryption error', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
      vi.mocked(safeStorage.decryptString).mockImplementation(() => {
        throw new Error('Decryption failed');
      });

      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'encryptedTokens') {
          return {
            accessToken: 'invalid-encrypted-token',
            refreshToken: 'invalid-encrypted-token',
          };
        }
        return { active: false, storageMode: 'cloud' };
      });

      const newController = new RemoteServerConfigCtr(mockApp);
      const result = await newController.getAccessToken();

      expect(result).toBeNull();
    });
  });

  describe('getRefreshToken', () => {
    it('should return decrypted refresh token', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
      vi.mocked(safeStorage.decryptString).mockImplementation((buffer: Buffer) =>
        buffer.toString(),
      );

      await controller.saveTokens('test-access-token', 'test-refresh-token');

      const result = await controller.getRefreshToken();

      expect(result).toBe('test-refresh-token');
    });

    it('should return null when no token exists', async () => {
      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'encryptedTokens') {
          return null;
        }
        return { active: false, storageMode: 'cloud' };
      });

      const newController = new RemoteServerConfigCtr(mockApp);
      const result = await newController.getRefreshToken();

      expect(result).toBeNull();
    });
  });

  describe('clearTokens', () => {
    it('should clear all tokens from memory and store', async () => {
      await controller.saveTokens('access', 'refresh', 3600);
      await controller.clearTokens();

      expect(mockStoreManager.delete).toHaveBeenCalledWith('encryptedTokens');

      // Verify tokens are cleared from memory
      const accessToken = await controller.getAccessToken();
      expect(accessToken).toBeNull();
    });

    it('should disconnect gateway when tokens are cleared', async () => {
      await controller.saveTokens('access', 'refresh', 3600);
      await controller.clearTokens();

      expect(mockGatewayConnectionSrv.disconnect).toHaveBeenCalled();
    });

    /** Local agent runs read the app's sign-in from a file that must follow it. */
    it("keeps local agent runs' sign-in file in step with the tokens", async () => {
      await controller.saveTokens('renewed-access', 'refresh', 3600);
      expect(appSignInMock.refreshAppSignIn).toHaveBeenCalledWith('renewed-access');

      await controller.clearTokens();
      expect(appSignInMock.withdrawAppSignIn).toHaveBeenCalled();
    });
  });

  describe('getTokenExpiresAt', () => {
    it('should return expiration time after saving tokens with expiration', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);

      const beforeSave = Date.now();
      await controller.saveTokens('access', 'refresh', 3600);
      const afterSave = Date.now();

      const expiresAt = controller.getTokenExpiresAt();

      expect(expiresAt).toBeDefined();
      expect(expiresAt).toBeGreaterThanOrEqual(beforeSave + 3600 * 1000);
      expect(expiresAt).toBeLessThanOrEqual(afterSave + 3600 * 1000);
    });

    it('should return undefined when no expiration is set', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);

      await controller.saveTokens('access', 'refresh');

      const expiresAt = controller.getTokenExpiresAt();

      expect(expiresAt).toBeUndefined();
    });
  });

  describe('isTokenExpiringSoon', () => {
    it('should return false when no expiration is set', () => {
      const result = controller.isTokenExpiringSoon();

      expect(result).toBe(false);
    });

    it('should return false when token is not expiring soon', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);

      // Token expires in 2 days (well beyond the 24-hour default buffer)
      await controller.saveTokens('access', 'refresh', 2 * 24 * 3600);

      // Default buffer is 24 hours
      const result = controller.isTokenExpiringSoon();

      expect(result).toBe(false);
    });

    it('should return true when token is within buffer time', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);

      // Token expires in 2 minutes
      await controller.saveTokens('access', 'refresh', 120);

      // Default buffer is 5 minutes, so token is expiring soon
      const result = controller.isTokenExpiringSoon();

      expect(result).toBe(true);
    });

    it('should respect custom buffer time', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);

      // Token expires in 10 minutes
      await controller.saveTokens('access', 'refresh', 600);

      // With 15 minute buffer, should be expiring soon
      const result = controller.isTokenExpiringSoon(15 * 60 * 1000);

      expect(result).toBe(true);
    });
  });

  describe('isNonRetryableError', () => {
    it('should return false for null/undefined error', () => {
      expect(controller.isNonRetryableError(undefined)).toBe(false);
      expect(controller.isNonRetryableError('')).toBe(false);
    });

    it('should return true for OIDC error codes', () => {
      expect(controller.isNonRetryableError('invalid_grant')).toBe(true);
      expect(controller.isNonRetryableError('Token refresh failed: invalid_client')).toBe(true);
      expect(controller.isNonRetryableError('unauthorized_client error')).toBe(true);
      expect(controller.isNonRetryableError('access_denied by user')).toBe(true);
      expect(controller.isNonRetryableError('invalid_scope requested')).toBe(true);
    });

    it('should return true for deterministic failures', () => {
      expect(controller.isNonRetryableError('No refresh token available')).toBe(true);
      expect(controller.isNonRetryableError('Remote server is not active or configured')).toBe(
        true,
      );
      expect(controller.isNonRetryableError('Missing tokens in refresh response')).toBe(true);
    });

    it('should return false for transient/network errors', () => {
      expect(controller.isNonRetryableError('Network error')).toBe(false);
      expect(controller.isNonRetryableError('fetch failed')).toBe(false);
      expect(controller.isNonRetryableError('ETIMEDOUT')).toBe(false);
      expect(controller.isNonRetryableError('Connection refused')).toBe(false);
    });

    it('should be case insensitive', () => {
      expect(controller.isNonRetryableError('INVALID_GRANT')).toBe(true);
      expect(controller.isNonRetryableError('NO REFRESH TOKEN AVAILABLE')).toBe(true);
    });
  });

  describe('refreshAccessToken', () => {
    /** Without the look-up of the address before. A refresh token must never be sent twice. */
    const refreshesSent = () =>
      mockFetch.mock.calls.filter(([, init]) => init?.body?.includes('grant_type=refresh_token'));

    it('should return error when remote server is not active', async () => {
      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'dataSyncConfig') {
          return { active: false, storageMode: 'cloud' };
        }
        return null;
      });

      const result = await controller.refreshAccessToken();

      expect(result.success).toBe(false);
      expect(result.error).toContain('not active');
    });

    it('should return error when no refresh token available', async () => {
      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'dataSyncConfig') {
          return {
            active: true,
            remoteServerUrl: 'https://server.com',
            storageMode: 'selfHost',
          };
        }
        if (key === 'encryptedTokens') {
          return null;
        }
        return null;
      });

      const newController = new RemoteServerConfigCtr(mockApp);
      const result = await newController.refreshAccessToken();

      expect(result.success).toBe(false);
      expect(result.error).toContain('No refresh token');
    });

    it('should refresh token successfully', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
      vi.mocked(safeStorage.decryptString).mockImplementation((buffer: Buffer) =>
        buffer.toString(),
      );

      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'dataSyncConfig') {
          return {
            active: true,
            remoteServerUrl: 'https://server.com',
            storageMode: 'selfHost',
          };
        }
        return null;
      });

      // Save initial tokens
      await controller.saveTokens('old-access', 'old-refresh');

      mockFetch.mockResolvedValue({
        json: () =>
          Promise.resolve({
            access_token: 'new-access-token',
            expires_in: 3600,
            refresh_token: 'new-refresh-token',
          }),
        ok: true,
      });

      const result = await controller.refreshAccessToken();

      expect(result.success).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://server.com/oidc/token',
        expect.objectContaining({
          body: expect.stringContaining('grant_type=refresh_token'),
          headers: expect.objectContaining({
            'User-Agent': 'LobeHub Desktop/1.2.3',
          }),
          method: 'POST',
        }),
      );
    });

    it('refreshes at the address that the server names for it', async () => {
      mockStoreManager.get.mockImplementation((key) =>
        key === 'dataSyncConfig'
          ? { active: true, remoteServerUrl: 'https://server.com', storageMode: 'selfHost' }
          : null,
      );
      await controller.saveTokens('old-access', 'old-refresh');
      mockFetch.mockImplementation(async (url: string) =>
        Response.json(
          url === 'https://server.com/trpc/lambda/config.getGlobalConfig'
            ? { result: { data: { json: { serverConfig: { oidcPublicUrl: 'https://id.test' } } } } }
            : { access_token: 'new-access-token', refresh_token: 'new-refresh-token' },
        ),
      );

      await expect(controller.refreshAccessToken()).resolves.toEqual({ success: true });

      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        'https://server.com/trpc/lambda/config.getGlobalConfig',
        'https://id.test/token',
      ]);
    });

    it.each([
      { error: 'invalid_grant' },
      { error: 'invalid_grant', error_description: 'grant request is invalid' },
      { error: 'invalid_client', error_description: 'client authentication failed' },
    ])('should classify refresh failure as non-retryable: %j', async (errorData) => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
      vi.mocked(safeStorage.decryptString).mockImplementation((buffer: Buffer) =>
        buffer.toString(),
      );

      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'dataSyncConfig') {
          return {
            active: true,
            remoteServerUrl: 'https://server.com',
            storageMode: 'selfHost',
          };
        }
        return null;
      });

      await controller.saveTokens('old-access', 'old-refresh');

      mockFetch.mockResolvedValue({
        json: () => Promise.resolve(errorData),
        ok: false,
        status: 400,
        statusText: 'Bad Request',
      });

      const result = await controller.refreshAccessToken();

      expect(result.success).toBe(false);
      expect(result.error).toContain('Token refresh failed');
      expect(result.error).toContain(errorData.error);
      if (errorData.error_description) {
        expect(result.error).toContain(errorData.error_description);
      }
      expect(controller.isNonRetryableError(result.error)).toBe(true);
      expect(refreshesSent()).toHaveLength(1);
    });

    it('should handle missing tokens in response', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
      vi.mocked(safeStorage.decryptString).mockImplementation((buffer: Buffer) =>
        buffer.toString(),
      );

      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'dataSyncConfig') {
          return {
            active: true,
            remoteServerUrl: 'https://server.com',
            storageMode: 'selfHost',
          };
        }
        return null;
      });

      await controller.saveTokens('old-access', 'old-refresh');

      mockFetch.mockResolvedValue({
        json: () => Promise.resolve({}), // Missing tokens
        ok: true,
      });

      const result = await controller.refreshAccessToken();

      expect(result.success).toBe(false);
      expect(result.error).toContain('Missing tokens');
    });

    it('should handle concurrent refresh requests by returning same result', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
      vi.mocked(safeStorage.decryptString).mockImplementation((buffer: Buffer) =>
        buffer.toString(),
      );

      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'dataSyncConfig') {
          return {
            active: true,
            remoteServerUrl: 'https://server.com',
            storageMode: 'selfHost',
          };
        }
        return null;
      });

      await controller.saveTokens('old-access', 'old-refresh');

      let resolvePromise: (value: any) => void;
      const delayedResponse = new Promise((resolve) => {
        resolvePromise = resolve;
      });

      mockFetch.mockReturnValue(delayedResponse);

      // Start two concurrent refresh requests
      const promise1 = controller.refreshAccessToken();
      const promise2 = controller.refreshAccessToken();

      // Resolve the fetch
      resolvePromise!({
        json: () =>
          Promise.resolve({
            access_token: 'new-access',
            expires_in: 3600,
            refresh_token: 'new-refresh',
          }),
        ok: true,
      });

      const [result1, result2] = await Promise.all([promise1, promise2]);

      // Both results should be equal (same success)
      expect(result1.success).toBe(true);
      expect(result2.success).toBe(true);
      expect(refreshesSent()).toHaveLength(1);
    });

    it('should not retry after a network error', async () => {
      const { safeStorage } = await import('electron');
      vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
      vi.mocked(safeStorage.decryptString).mockImplementation((buffer: Buffer) =>
        buffer.toString(),
      );

      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'dataSyncConfig') {
          return {
            active: true,
            remoteServerUrl: 'https://server.com',
            storageMode: 'selfHost',
          };
        }
        return null;
      });

      await controller.saveTokens('old-access', 'old-refresh');

      mockFetch.mockRejectedValue(new Error('Network error'));

      const result = await controller.refreshAccessToken();

      expect(result.success).toBe(false);
      expect(result.error).toContain('Network error');
      expect(controller.isNonRetryableError(result.error)).toBe(false);
      expect(refreshesSent()).toHaveLength(1);
    });
  });

  describe('afterAppReady', () => {
    it('should load tokens from store', () => {
      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'encryptedTokens') {
          return {
            accessToken: 'stored-access',
            expiresAt: Date.now() + 3600000,
            refreshToken: 'stored-refresh',
          };
        }
        return { active: false, storageMode: 'cloud' };
      });

      const newController = new RemoteServerConfigCtr(mockApp);
      newController.afterAppReady();

      // Verify tokens were loaded by checking getTokenExpiresAt
      expect(newController.getTokenExpiresAt()).toBeDefined();
    });

    it('should load lastRefreshAt from store', () => {
      const lastRefreshTime = Date.now() - 3600000; // 1 hour ago
      mockStoreManager.get.mockImplementation((key) => {
        if (key === 'encryptedTokens') {
          return {
            accessToken: 'stored-access',
            expiresAt: Date.now() + 3600000,
            lastRefreshAt: lastRefreshTime,
            refreshToken: 'stored-refresh',
          };
        }
        return { active: false, storageMode: 'cloud' };
      });

      const newController = new RemoteServerConfigCtr(mockApp);
      newController.afterAppReady();

      // Verify lastRefreshAt was loaded
      expect(newController.getLastTokenRefreshAt()).toBe(lastRefreshTime);
    });

    describe('dev login file', () => {
      let dir: string;
      let file: string;

      beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), 'lobe-dev-login-'));
        file = path.join(dir, 'login.json');
        writeFileSync(
          file,
          JSON.stringify({
            accessToken: 'dev-access',
            expiresIn: 3600,
            remoteServerUrl: 'http://localhost:3010',
          }),
        );
        vi.stubEnv('LOBE_DESKTOP_DEV_REMOTE_LOGIN', file);
      });

      afterEach(() => {
        vi.unstubAllEnvs();
        env.isDev = false;
        rmSync(dir, { force: true, recursive: true });
      });

      it('signs a dev build in to the local server from the launcher file', async () => {
        env.isDev = true;
        const stored = new Map<string, unknown>();
        mockStoreManager.set.mockImplementation((key: string, value: unknown) => {
          stored.set(key, value);
        });
        mockStoreManager.get.mockImplementation((key: string) => stored.get(key));

        const newController = new RemoteServerConfigCtr(mockApp);
        // Before windows open: the main window must start in the app, not the onboarding.
        newController.beforeAppReady();
        expect(stored.get('dataSyncConfig')).toEqual({
          active: true,
          remoteServerUrl: 'http://localhost:3010',
          storageMode: 'selfHost',
        });
        expect(stored.get('desktopOnboardingCompleted')).toBe(true);

        newController.afterAppReady();
        expect(await newController.getAccessToken()).toBe('dev-access');
      });

      it('ignores the file outside a dev build', () => {
        const newController = new RemoteServerConfigCtr(mockApp);
        newController.beforeAppReady();
        newController.afterAppReady();

        expect(mockStoreManager.set).not.toHaveBeenCalledWith('dataSyncConfig', expect.anything());
      });
    });
  });

  describe('getLastTokenRefreshAt', () => {
    it('should return undefined when no tokens have been saved', () => {
      expect(controller.getLastTokenRefreshAt()).toBeUndefined();
    });

    it('should return the last refresh time after saving tokens', async () => {
      const beforeSave = Date.now();
      await controller.saveTokens('access', 'refresh', 3600);
      const afterSave = Date.now();

      const lastRefreshAt = controller.getLastTokenRefreshAt();

      expect(lastRefreshAt).toBeDefined();
      expect(lastRefreshAt).toBeGreaterThanOrEqual(beforeSave);
      expect(lastRefreshAt).toBeLessThanOrEqual(afterSave);
    });

    it('should persist lastRefreshAt to store when saving tokens', async () => {
      await controller.saveTokens('access', 'refresh', 3600);

      expect(mockStoreManager.set).toHaveBeenCalledWith(
        'encryptedTokens',
        expect.objectContaining({
          lastRefreshAt: expect.any(Number),
        }),
      );
    });

    it('should hand the new access token to the live gateway connection', async () => {
      await controller.saveTokens('fresh-access', 'refresh', 3600);

      expect(mockGatewayConnectionSrv.updatePersonalToken).toHaveBeenCalledWith('fresh-access');
    });
  });

  describe('getRemoteServerUrl', () => {
    it('should return official cloud server for cloud mode', async () => {
      mockStoreManager.get.mockReturnValue({
        active: true,
        storageMode: 'cloud',
      });

      const result = await controller.getRemoteServerUrl();

      expect(result).toBe('https://cloud.lobehub.com');
    });

    it('should return custom URL for selfHost mode', async () => {
      mockStoreManager.get.mockReturnValue({
        active: true,
        remoteServerUrl: 'https://my-server.com',
        storageMode: 'selfHost',
      });

      const result = await controller.getRemoteServerUrl();

      expect(result).toBe('https://my-server.com');
    });

    it('should use provided config instead of stored config', async () => {
      const customConfig: DataSyncConfig = {
        active: true,
        remoteServerUrl: 'https://custom-server.com',
        storageMode: 'selfHost',
      };

      const result = await controller.getRemoteServerUrl(customConfig);

      expect(result).toBe('https://custom-server.com');
    });
  });

  describe('isRemoteServerConfigured', () => {
    it('should return false when active is undefined', async () => {
      mockStoreManager.get.mockReturnValue({
        storageMode: 'cloud',
      });

      const result = await controller.isRemoteServerConfigured();

      expect(result).toBe(false);
    });

    it('should return true for active cloud mode (no remoteServerUrl needed)', async () => {
      mockStoreManager.get.mockReturnValue({
        active: true,
        storageMode: 'cloud',
        // remoteServerUrl is undefined for cloud mode
      });

      const result = await controller.isRemoteServerConfigured();

      expect(result).toBe(true);
    });

    it('should return true for active selfHost mode with remoteServerUrl', async () => {
      mockStoreManager.get.mockReturnValue({
        active: true,
        remoteServerUrl: 'https://my-server.com',
        storageMode: 'selfHost',
      });

      const result = await controller.isRemoteServerConfigured();

      expect(result).toBe(true);
    });

    it('should return false for inactive config', async () => {
      mockStoreManager.get.mockReturnValue({
        active: false,
        storageMode: 'cloud',
      });

      const result = await controller.isRemoteServerConfigured();

      expect(result).toBe(false);
    });

    it('should return false for selfHost mode without remoteServerUrl', async () => {
      mockStoreManager.get.mockReturnValue({
        active: true,
        storageMode: 'selfHost',
        // remoteServerUrl is undefined
      });

      const result = await controller.isRemoteServerConfigured();

      expect(result).toBe(false);
    });

    it('should return false for selfHost mode with blank remoteServerUrl', async () => {
      mockStoreManager.get.mockReturnValue({
        active: true,
        remoteServerUrl: '   ',
        storageMode: 'selfHost',
      });

      const result = await controller.isRemoteServerConfigured();

      expect(result).toBe(false);
    });

    it('should return false for selfHost mode with invalid remoteServerUrl', async () => {
      mockStoreManager.get.mockReturnValue({
        active: true,
        remoteServerUrl: 'foo',
        storageMode: 'selfHost',
      });

      const result = await controller.isRemoteServerConfigured();

      expect(result).toBe(false);
    });

    it('should use provided config instead of fetching', async () => {
      // Store has inactive config
      mockStoreManager.get.mockReturnValue({
        active: false,
        storageMode: 'cloud',
      });

      // But we provide an active config
      const result = await controller.isRemoteServerConfigured({
        active: true,
        storageMode: 'cloud',
      });

      expect(result).toBe(true);
    });
  });
});
