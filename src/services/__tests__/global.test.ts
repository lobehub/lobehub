import { type Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lambdaClient } from '@/libs/trpc/client';
import { type GlobalRuntimeConfig } from '@/types/serverConfig';

import { globalService } from '../global';

global.fetch = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
});

vi.mock('@/libs/trpc/client', () => {
  return {
    lambdaClient: {
      config: {
        getGlobalConfig: { query: vi.fn() },
        getDefaultAgentConfig: { query: vi.fn() },
      },
    },
  };
});

describe('GlobalService', () => {
  describe('getLatestVersion', () => {
    const LATEST_RELEASE_URL = 'https://api.github.com/repos/lobehub/lobehub/releases/latest';

    it('should return the latest stable release version without the v prefix', async () => {
      (fetch as Mock).mockResolvedValue({
        json: () => Promise.resolve({ tag_name: 'v2.3.9' }),
        ok: true,
      });

      const version = await globalService.getLatestVersion();

      expect(fetch).toHaveBeenCalledWith(LATEST_RELEASE_URL);
      expect(version).toBe('2.3.9');
    });

    it('should keep a tag that has no v prefix as-is', async () => {
      (fetch as Mock).mockResolvedValue({
        json: () => Promise.resolve({ tag_name: '2.3.9' }),
        ok: true,
      });

      await expect(globalService.getLatestVersion()).resolves.toBe('2.3.9');
    });

    it('should throw when the release has no tag name', async () => {
      (fetch as Mock).mockResolvedValue({ json: () => Promise.resolve({}), ok: true });

      await expect(globalService.getLatestVersion()).rejects.toThrow(
        'Latest release has no tag name',
      );
    });

    it('should throw when the request is not ok (e.g. rate limited)', async () => {
      (fetch as Mock).mockResolvedValue({
        json: () => Promise.resolve({ message: 'API rate limit exceeded' }),
        ok: false,
        status: 403,
      });

      await expect(globalService.getLatestVersion()).rejects.toThrow(
        'Failed to fetch latest version: 403',
      );
    });

    it('should throw an error when the fetch call fails', async () => {
      (fetch as Mock).mockRejectedValue(new Error('Network error'));

      await expect(globalService.getLatestVersion()).rejects.toThrow('Network error');
    });

    it('should handle non-JSON responses gracefully', async () => {
      (fetch as Mock).mockResolvedValue({
        json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON at position 0')),
        ok: true,
      });

      await expect(globalService.getLatestVersion()).rejects.toThrow(SyntaxError);
    });
  });

  describe('ServerConfig', () => {
    it('should return the serverConfig when fetch is successful', async () => {
      // Arrange
      const mockConfig = {
        serverConfig: { enabledOAuthSSO: true },
        serverFeatureFlags: {},
      } as GlobalRuntimeConfig;
      vi.spyOn(lambdaClient.config.getGlobalConfig, 'query').mockResolvedValue(mockConfig);

      // Act
      const config = await globalService.getGlobalConfig();

      // Assert
      expect(config).toEqual(mockConfig);
    });

    it('should return the defaultAgentConfig when fetch is successful', async () => {
      // Arrange
      vi.spyOn(lambdaClient.config.getDefaultAgentConfig, 'query').mockResolvedValue({
        model: 'gemini-pro',
      });

      // Act
      const config = await globalService.getDefaultAgentConfig();

      // Assert
      expect(config).toEqual({ model: 'gemini-pro' });
    });
  });
});
