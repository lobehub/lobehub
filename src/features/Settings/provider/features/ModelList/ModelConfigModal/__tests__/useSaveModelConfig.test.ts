import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAiInfraStore } from '@/store/aiInfra';

import { useSaveModelConfig } from '../useSaveModelConfig';

const model = {
  abilities: { functionCall: true },
  displayName: 'GPT-6.2 Sol',
  enabled: true,
  id: 'gpt-6.2-sol',
  settings: { extendParams: ['preserveThinking'] },
  source: 'builtin',
  type: 'chat',
};

const updateAiModelsConfig = vi.fn();
const updateModelReasoningConfig = vi.fn();

const save = (values: object, options?: { preferencesOnly?: boolean }) =>
  renderHook(() => useSaveModelConfig(model.id, options)).result.current({ ...model, ...values });

describe('useSaveModelConfig', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useAiInfraStore.setState({
      activeAiProvider: 'chatgpt',
      aiModelListMap: { chatgpt: [model] },
      builtinAiModelList: [],
      updateAiModelsConfig,
      updateModelReasoningConfig,
    } as never);
  });

  it('saves only the personal setting when the model itself was not edited', async () => {
    await save({ preserveThinking: true });

    expect(updateModelReasoningConfig).toHaveBeenCalledWith(
      'gpt-6.2-sol',
      'chatgpt',
      { preserveThinking: true },
      { silent: true },
    );
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
  });

  it('saves an edited model without touching an untouched personal setting', async () => {
    await save({ displayName: 'Sol' });

    expect(updateAiModelsConfig).toHaveBeenCalledWith(
      'gpt-6.2-sol',
      'chatgpt',
      expect.objectContaining({ displayName: 'Sol' }),
    );
    expect(updateModelReasoningConfig).not.toHaveBeenCalled();
  });

  it('never writes the model for a user who may only set preferences', async () => {
    await save({ displayName: 'Sol', preserveThinking: false }, { preferencesOnly: true });

    expect(updateModelReasoningConfig).toHaveBeenCalled();
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
  });

  it('hands a failed save to the caller', async () => {
    updateModelReasoningConfig.mockRejectedValue(new Error('offline'));
    await expect(save({ preserveThinking: true })).rejects.toThrow('offline');
  });
});
