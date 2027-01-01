// @vitest-environment node
// Import the module under test after mocks are set up
import { createTRPCClient, httpLink } from '@trpc/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { createAsyncServerClient } from '../caller';

// Create mockable appEnv - use object property to allow mutation
const mockAppEnv: { APP_URL?: string; INTERNAL_APP_URL?: string | null | undefined } = {
  APP_URL: 'https://public.example.com',
  INTERNAL_APP_URL: 'http://localhost:3210',
};

// Mock dependencies before importing the module under test
vi.mock('@trpc/client', () => ({
  createTRPCClient: vi.fn(),
  httpLink: vi.fn(function (options) {
    return options;
  }),
}));

vi.mock('@/envs/app', () => ({
  get appEnv() {
    return mockAppEnv;
  },
}));

vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: {
    initWithEnvKey: vi.fn(),
  },
}));

vi.mock('@/config/db', () => ({
  serverDBEnv: {
    KEY_VAULTS_SECRET: 'test-secret-key',
  },
}));

vi.mock('@/const/version', () => ({
  isDesktop: false,
}));

vi.mock('@/libs/trpc/utils/internalJwt', () => ({
  signInternalJWT: vi.fn().mockResolvedValue('mock-internal-jwt-token'),
}));

describe('createAsyncServerClient - INTERNAL_APP_URL Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    const mockEncrypt = vi.fn().mockResolvedValue('encrypted-payload-data');
    vi.mocked(KeyVaultsGateKeeper.initWithEnvKey).mockResolvedValue({
      encrypt: mockEncrypt,
    } as any);
    vi.mocked(createTRPCClient).mockReturnValue({ _mockClient: true } as any);

    // Reset to default values by mutating the object
    mockAppEnv.APP_URL = 'https://public.example.com';
    mockAppEnv.INTERNAL_APP_URL = 'http://localhost:3210';
  });

  describe('URL selection logic', () => {
    it('should use INTERNAL_APP_URL when both APP_URL and INTERNAL_APP_URL are set', async () => {
      mockAppEnv.APP_URL = 'https://public.example.com';
      mockAppEnv.INTERNAL_APP_URL = 'http://localhost:3210';

      await createAsyncServerClient('user-123');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      expect(httpLinkOptions.url).toBe('http://localhost:3210/trpc/async');
      expect(httpLinkOptions.url).not.toContain('public.example.com');
    });

    it('should fall back to APP_URL when INTERNAL_APP_URL is not set in env', async () => {
      // Simulating the result of getInternalAppUrl() when INTERNAL_APP_URL is not in env
      // In this case, appEnv.INTERNAL_APP_URL would equal appEnv.APP_URL
      mockAppEnv.APP_URL = 'https://fallback.example.com';
      mockAppEnv.INTERNAL_APP_URL = 'https://fallback.example.com'; // getInternalAppUrl() returns APP_URL

      await createAsyncServerClient('user-456');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      expect(httpLinkOptions.url).toBe('https://fallback.example.com/trpc/async');
    });

    it('should use localhost to bypass CDN proxy', async () => {
      mockAppEnv.APP_URL = 'https://cdn-proxied.example.com';
      mockAppEnv.INTERNAL_APP_URL = 'http://127.0.0.1:3210';

      await createAsyncServerClient('user-789');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      expect(httpLinkOptions.url).toBe('http://127.0.0.1:3210/trpc/async');
      expect(httpLinkOptions.url).not.toContain('cdn-proxied');
    });

    it('should use internal service name in Docker network', async () => {
      mockAppEnv.APP_URL = 'https://public.example.com';
      mockAppEnv.INTERNAL_APP_URL = 'http://lobe-service:3210';

      await createAsyncServerClient('user-docker');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      expect(httpLinkOptions.url).toBe('http://lobe-service:3210/trpc/async');
    });

    it('should handle INTERNAL_APP_URL with trailing slash', async () => {
      mockAppEnv.INTERNAL_APP_URL = 'http://localhost:3210/';

      await createAsyncServerClient('user-trailing');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      // urlJoin should normalize the trailing slash
      expect(httpLinkOptions.url).toBe('http://localhost:3210/trpc/async');
    });

    it('should handle INTERNAL_APP_URL without trailing slash', async () => {
      mockAppEnv.INTERNAL_APP_URL = 'https://example.com';

      await createAsyncServerClient('user-no-trailing');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      expect(httpLinkOptions.url).toBe('https://example.com/trpc/async');
    });
  });

  describe('authentication and headers', () => {
    it('should include Authorization header with internal JWT token', async () => {
      await createAsyncServerClient('user-auth');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      expect(httpLinkOptions.headers).toHaveProperty('Authorization');
      expect(httpLinkOptions.headers.Authorization).toBe('mock-internal-jwt-token');
    });

    it('should encrypt and include userId in x-lobe-chat-auth header', async () => {
      const mockEncrypt = vi.fn().mockResolvedValue('test-encrypted-auth-data');
      vi.mocked(KeyVaultsGateKeeper.initWithEnvKey).mockResolvedValueOnce({
        encrypt: mockEncrypt,
      } as any);

      await createAsyncServerClient('user-encrypt');

      expect(KeyVaultsGateKeeper.initWithEnvKey).toHaveBeenCalled();
      expect(mockEncrypt).toHaveBeenCalledWith(JSON.stringify({ userId: 'user-encrypt' }));

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      // The header name is from LOBE_CHAT_AUTH_HEADER constant
      expect(httpLinkOptions.headers).toHaveProperty('Authorization');
      // The X-lobe-chat-auth header should be present
      expect(Object.keys(httpLinkOptions.headers)).toContain('X-lobe-chat-auth');
      expect(httpLinkOptions.headers['X-lobe-chat-auth']).toBe('test-encrypted-auth-data');
    });
  });

  describe('error handling', () => {
    it('should handle encryption failure gracefully', async () => {
      const mockEncrypt = vi.fn().mockRejectedValueOnce(new Error('Encryption failed'));
      vi.mocked(KeyVaultsGateKeeper.initWithEnvKey).mockResolvedValueOnce({
        encrypt: mockEncrypt,
      } as any);

      await expect(createAsyncServerClient('user-enc-fail')).rejects.toThrow('Encryption failed');

      expect(KeyVaultsGateKeeper.initWithEnvKey).toHaveBeenCalled();
    });

    it('should handle empty string INTERNAL_APP_URL', async () => {
      mockAppEnv.APP_URL = 'https://fallback-from-empty.com';
      mockAppEnv.INTERNAL_APP_URL = '';

      await createAsyncServerClient('user-empty');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      // Empty string is falsy, so urlJoin will use it but result may vary
      expect(httpLinkOptions.url).toBeDefined();
      expect(httpLinkOptions.url).toContain('trpc/async');
    });

    it('should handle malformed URL gracefully', async () => {
      mockAppEnv.INTERNAL_APP_URL = 'not-a-valid-url';

      await createAsyncServerClient('user-malformed');

      const config = vi.mocked(createTRPCClient).mock.calls[0][0];
      const httpLinkOptions = config.links[0] as any;

      // urlJoin will still create a result, even if base is malformed
      expect(httpLinkOptions.url).toBeDefined();
      expect(httpLinkOptions.url).toContain('trpc/async');
    });
  });

  describe('TRPC client configuration', () => {
    it('should configure httpLink with proper options', async () => {
      await createAsyncServerClient('user-config');

      expect(httpLink).toHaveBeenCalled();
      const httpLinkOptions = vi.mocked(httpLink).mock.calls[0][0];

      expect(httpLinkOptions).toHaveProperty('url');
      expect(httpLinkOptions).toHaveProperty('headers');
      expect(httpLinkOptions).toHaveProperty('transformer');
    });

    it('should pass httpLink result to createTRPCClient', async () => {
      await createAsyncServerClient('user-link');

      expect(createTRPCClient).toHaveBeenCalledWith({
        links: expect.arrayContaining([
          expect.objectContaining({
            url: expect.any(String),
            headers: expect.any(Object),
          }),
        ]),
      });
    });
  });
});
