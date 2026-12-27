// @vitest-environment node
import { ModelRuntime } from '@lobechat/model-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initModelRuntimeFromDB } from './index';

describe('initModelRuntimeFromDB provider config', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [{ sendImagesAsBase64: true }, true],
    [{ sendImagesAsBase64: false }, false],
    [{}, undefined],
  ])('hands %j to the runtime', async (config, expected) => {
    const create = vi.spyOn(ModelRuntime, 'createProviderRuntime').mockReturnValue({} as any);

    await initModelRuntimeFromDB({} as any, 'user', 'my-relay', undefined, async () => ({
      config,
      settings: { sdkType: 'anthropic' },
    }));

    const [provider, options] = create.mock.calls[0] as [string, Record<string, unknown>];
    expect(provider).toBe('anthropic');
    expect(options.sendImagesAsBase64).toBe(expected);
    expect('sendImagesAsBase64' in options).toBe(expected !== undefined);
  });
});
