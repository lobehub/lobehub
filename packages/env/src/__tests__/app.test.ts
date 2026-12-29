// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('getServerConfig', () => {
  beforeEach(() => {
    // Reset modules to clear the cached config
    vi.resetModules();
  });

  describe('index url', () => {
    it('should return default URLs when no environment variables are set', async () => {
      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.AGENTS_INDEX_URL).toBe(
        'https://registry.npmmirror.com/@lobehub/agents-index/v1/files/public',
      );
      expect(config.PLUGINS_INDEX_URL).toBe(
        'https://registry.npmmirror.com/@lobehub/plugins-index/v1/files/public',
      );
    });

    it('should return custom URLs when environment variables are set', async () => {
      process.env.AGENTS_INDEX_URL = 'https://custom-agents-url.com';
      process.env.PLUGINS_INDEX_URL = 'https://custom-plugins-url.com';
      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.AGENTS_INDEX_URL).toBe('https://custom-agents-url.com');
      expect(config.PLUGINS_INDEX_URL).toBe('https://custom-plugins-url.com');
    });

    it('should return default URLs when environment variables are empty string', async () => {
      process.env.AGENTS_INDEX_URL = '';
      process.env.PLUGINS_INDEX_URL = '';

      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.AGENTS_INDEX_URL).toBe(
        'https://registry.npmmirror.com/@lobehub/agents-index/v1/files/public',
      );
      expect(config.PLUGINS_INDEX_URL).toBe(
        'https://registry.npmmirror.com/@lobehub/plugins-index/v1/files/public',
      );
    });
  });

  describe('INTERNAL_APP_URL', () => {
    it('should default to APP_URL when INTERNAL_APP_URL is not set', async () => {
      process.env.APP_URL = 'https://example.com';
      delete process.env.INTERNAL_APP_URL;

      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.INTERNAL_APP_URL).toBe('https://example.com');
    });

    it('should use INTERNAL_APP_URL when explicitly set', async () => {
      process.env.APP_URL = 'https://public.example.com';
      process.env.INTERNAL_APP_URL = 'http://localhost:3210';

      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.INTERNAL_APP_URL).toBe('http://localhost:3210');
    });

    it('should use INTERNAL_APP_URL over APP_URL when both are set', async () => {
      process.env.APP_URL = 'https://public.example.com';
      process.env.INTERNAL_APP_URL = 'http://internal-service:3210';

      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.APP_URL).toBe('https://public.example.com');
      expect(config.INTERNAL_APP_URL).toBe('http://internal-service:3210');
    });

    it('should handle localhost INTERNAL_APP_URL for bypassing CDN', async () => {
      process.env.APP_URL = 'https://cloudflare-proxied.com';
      process.env.INTERNAL_APP_URL = 'http://127.0.0.1:3210';

      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.INTERNAL_APP_URL).toBe('http://127.0.0.1:3210');
    });
  });
});

describe('APP_URL fallback', () => {
  beforeEach(() => {
    vi.resetModules();
    // Clean up all related env vars
    delete process.env.APP_URL;
    delete process.env.PORT;
  });

  it('should use APP_URL when explicitly set', async () => {
    process.env.APP_URL = 'https://custom-app.com';

    const { getAppConfig } = await import('../app');
    const config = getAppConfig();
    expect(config.APP_URL).toBe('https://custom-app.com');
  });

  describe('local environment', () => {
    it('should use localhost:3010 in development', async () => {
      vi.stubEnv('NODE_ENV', 'development');

      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.APP_URL).toBe('http://localhost:3010');
    });

    it('should use localhost:3210 in non-development', async () => {
      vi.stubEnv('NODE_ENV', 'test');

      const { getAppConfig } = await import('../app');
      const config = getAppConfig();
      expect(config.APP_URL).toBe('http://localhost:3210');
    });
  });
});

describe('video generation completion settings', () => {
  beforeEach(() => {
    vi.resetModules();
    delete process.env.VIDEO_GENERATION_PREFER_WEBHOOK;
    delete process.env.WEBHOOK_PROXY_URL;
  });

  it('should default to polling', async () => {
    const { getAppConfig } = await import('../app');

    expect(getAppConfig().VIDEO_GENERATION_PREFER_WEBHOOK).toBe(false);
  });

  it('should enable the webhook preference with an explicit flag', async () => {
    process.env.VIDEO_GENERATION_PREFER_WEBHOOK = '1';

    const { getAppConfig } = await import('../app');

    expect(getAppConfig().VIDEO_GENERATION_PREFER_WEBHOOK).toBe(true);
  });

  it('should expose the typed webhook proxy URL', async () => {
    process.env.WEBHOOK_PROXY_URL = 'https://video-webhook.example.com';

    const { getAppConfig } = await import('../app');

    expect(getAppConfig().WEBHOOK_PROXY_URL).toBe('https://video-webhook.example.com');
  });
});
