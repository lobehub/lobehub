// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { LobeBedrockAI } from './index';

describe('LobeBedrockAI configureClient', () => {
  it.each([
    { accessKeyId: 'test-access-key-id', accessKeySecret: 'test-access-key-secret' },
    { apiKey: 'test-api-key' },
  ])('should hand its client to configureClient', (credentials) => {
    const configureClient = vi.fn();

    const instance = new LobeBedrockAI({ ...credentials, configureClient });

    expect(configureClient).toHaveBeenCalledExactlyOnceWith(instance['client']);
  });
});
