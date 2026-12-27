import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiProviderService } from '@/services/aiProvider';
import { useAiInfraStore } from '@/store/aiInfra';

import { createPayloadWithKeyVaults } from '../_auth';

const provider = 'my-relay';
const initialState = useAiInfraStore.getState();

const seed = (config: Record<string, unknown>) =>
  act(() => {
    useAiInfraStore.setState({
      aiProviderRuntimeConfig: {
        [provider]: { config, keyVaults: { apiKey: 'k' }, settings: { sdkType: 'anthropic' } },
      },
      refreshAiProviderDetail: vi.fn(),
    });
  });

describe('createPayloadWithKeyVaults provider config', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    act(() => useAiInfraStore.setState(initialState, true));
  });

  it('leaves the image option out until the user sets it', () => {
    seed({});
    expect(createPayloadWithKeyVaults(provider)).not.toHaveProperty('sendImagesAsBase64');
  });

  it('uses the switch right after it is saved, and keeps the other switches', async () => {
    seed({ enableResponseApi: true });
    vi.spyOn(aiProviderService, 'updateAiProviderConfig').mockResolvedValue(undefined as any);

    await act(() =>
      useAiInfraStore
        .getState()
        .updateAiProviderConfig(provider, { config: { sendImagesAsBase64: true } }),
    );

    expect(createPayloadWithKeyVaults(provider)).toMatchObject({ sendImagesAsBase64: true });
    expect(useAiInfraStore.getState().aiProviderRuntimeConfig[provider].config).toEqual({
      enableResponseApi: true,
      sendImagesAsBase64: true,
    });
  });
});
