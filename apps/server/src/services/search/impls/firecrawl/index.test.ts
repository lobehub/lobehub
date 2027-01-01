import { afterEach, describe, expect, it, vi } from 'vitest';

import { FirecrawlImpl } from './index';

describe('FirecrawlImpl.isConfigured', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    { configured: false, key: '', url: '' },
    { configured: true, key: 'fc-key', url: '' },
    // A self-hosted instance takes requests without a key.
    { configured: true, key: '', url: 'http://firecrawl.internal/v2' },
  ])('is $configured with key "$key" and url "$url"', ({ configured, key, url }) => {
    vi.stubEnv('FIRECRAWL_API_KEY', key);
    vi.stubEnv('FIRECRAWL_URL', url);

    expect(new FirecrawlImpl().isConfigured()).toBe(configured);
  });
});
