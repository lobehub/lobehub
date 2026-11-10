import { AiModelSourceEnum, type AiProviderModelListItem } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { type AIProviderStoreState, initialState } from '@/store/aiInfra/initialState';

import { aiModelSelectors } from './selectors';

describe('aiModelSelectors', () => {
  const models: AiProviderModelListItem[] = [
    {
      id: 'model1',
      type: 'chat',
      enabled: true,
      displayName: 'Model One',
    },
    {
      id: 'model2',
      type: 'chat',
      enabled: false,
      displayName: 'Model Two',
    },
    {
      id: 'model3',
      type: 'embedding',
      enabled: true,
      displayName: 'Model Three',
    },
    {
      id: 'model4',
      type: 'chat',
      enabled: true,
      source: AiModelSourceEnum.Remote,
      displayName: 'Remote Model',
    },
  ];

  const mockState: AIProviderStoreState = {
    ...initialState,
    // The model list is a replica keyed by provider; the selectors read the
    // active provider's entry.
    activeAiProvider: 'provider1',
    aiModelListMap: { provider1: models },
    builtinAiModelList: [],
    modelSearchKeyword: '',
    aiModelLoadingIds: ['model2'],
    enabledAiModels: [
      {
        id: 'model1',
        providerId: 'provider1',
        abilities: {
          functionCall: true,
          vision: true,
          reasoning: true,
          imageOutput: true,
        },
        contextWindowTokens: 4000,
        settings: {
          disabledParams: ['temperature', 'top_p'],
        },
        type: 'chat',
      },
      {
        id: 'model4',
        providerId: 'provider2',
        abilities: {
          functionCall: false,
          vision: false,
          reasoning: false,
        },
        type: 'chat',
      },
    ],
    activeProviderModelList: [],
    aiProviderConfigUpdatingIds: [],
    aiProviderDetailMap: {},
    aiProviderList: [],
    aiProviderLoadingIds: [],
    providerSearchKeyword: '',
    aiProviderRuntimeConfig: {},
    initAiProviderList: false,
    isInitAiProviderRuntimeState: false,
    modelReasoningConfigMap: {},
    modelReasoningConfigUpdatingKeys: [],
    providerBindingAgentTypes: {},
  };

  describe('aiProviderChatModelListIds', () => {
    it('should return ids of chat type models', () => {
      const result = aiModelSelectors.aiProviderChatModelListIds(mockState);
      expect(result).toEqual(['model1', 'model2', 'model4']);
    });
  });

  describe('enabledAiProviderModelList', () => {
    it('should return enabled models', () => {
      const result = aiModelSelectors.enabledAiProviderModelList(mockState);
      expect(result).toHaveLength(3);
      expect(result.map((m) => m.id)).toEqual(['model1', 'model3', 'model4']);
    });
  });

  describe('disabledAiProviderModelList', () => {
    it('should return disabled models', () => {
      const result = aiModelSelectors.disabledAiProviderModelList(mockState);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('model2');
    });
  });

  describe('filteredAiProviderModelList', () => {
    it('should filter models by id', () => {
      const state = { ...mockState, modelSearchKeyword: 'model1' };
      const result = aiModelSelectors.filteredAiProviderModelList(state);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('model1');
    });

    it('should filter models by display name', () => {
      const state = { ...mockState, modelSearchKeyword: 'remote' };
      const result = aiModelSelectors.filteredAiProviderModelList(state);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('model4');
    });

    it('should handle empty keyword', () => {
      const result = aiModelSelectors.filteredAiProviderModelList(mockState);
      expect(result).toHaveLength(models.length);
    });
  });

  describe('totalAiProviderModelList', () => {
    it('should return total number of models', () => {
      const result = aiModelSelectors.totalAiProviderModelList(mockState);
      expect(result).toBe(4);
    });
  });

  describe('isEmptyAiProviderModelList', () => {
    it('should return true when list is empty', () => {
      const state = { ...mockState, aiModelListMap: {} };
      const result = aiModelSelectors.isEmptyAiProviderModelList(state);
      expect(result).toBe(true);
    });

    it('should return false when list is not empty', () => {
      const result = aiModelSelectors.isEmptyAiProviderModelList(mockState);
      expect(result).toBe(false);
    });
  });

  describe('hasRemoteModels', () => {
    it('should return true when remote models exist', () => {
      const result = aiModelSelectors.hasRemoteModels(mockState);
      expect(result).toBe(true);
    });

    it('should return false when no remote models exist', () => {
      const state = {
        ...mockState,
        aiModelListMap: {
          provider1: models.filter(
            (m) => !('source' in m) || m.source !== AiModelSourceEnum.Remote,
          ),
        },
      };
      const result = aiModelSelectors.hasRemoteModels(state);
      expect(result).toBe(false);
    });
  });

  describe('isModelEnabled', () => {
    it('should return true for enabled model', () => {
      const result = aiModelSelectors.isModelEnabled('model1')(mockState);
      expect(result).toBe(true);
    });

    it('should return false for disabled model', () => {
      const result = aiModelSelectors.isModelEnabled('model2')(mockState);
      expect(result).toBe(false);
    });
  });

  describe('isModelLoading', () => {
    it('should return true for loading model', () => {
      const result = aiModelSelectors.isModelLoading('model2')(mockState);
      expect(result).toBe(true);
    });

    it('should return false for non-loading model', () => {
      const result = aiModelSelectors.isModelLoading('model1')(mockState);
      expect(result).toBe(false);
    });
  });

  describe('getAiModelById', () => {
    it('should return model by id', () => {
      const result = aiModelSelectors.getAiModelById('model1')(mockState);
      expect(result).toBeDefined();
      expect(result?.id).toBe('model1');
    });

    it('should return undefined for non-existent model', () => {
      const result = aiModelSelectors.getAiModelById('nonexistent')(mockState);
      expect(result).toBeUndefined();
    });
  });

  describe('model capability checks', () => {
    it('should check tool use support', () => {
      expect(aiModelSelectors.isModelSupportToolUse('model1', 'provider1')(mockState)).toBe(true);
      expect(aiModelSelectors.isModelSupportToolUse('model4', 'provider2')(mockState)).toBe(false);
    });

    it('should check vision support', () => {
      expect(aiModelSelectors.isModelSupportVision('model1', 'provider1')(mockState)).toBe(true);
      expect(aiModelSelectors.isModelSupportVision('model4', 'provider2')(mockState)).toBe(false);
    });

    it('should check reasoning support', () => {
      expect(aiModelSelectors.isModelSupportReasoning('model1', 'provider1')(mockState)).toBe(true);
      expect(aiModelSelectors.isModelSupportReasoning('model4', 'provider2')(mockState)).toBe(
        false,
      );
    });

    it('should check image output support', () => {
      expect(aiModelSelectors.isModelSupportImageOutput('model1', 'provider1')(mockState)).toBe(
        true,
      );
      // Missing ability defaults to false via `|| false` coercion.
      expect(aiModelSelectors.isModelSupportImageOutput('model4', 'provider2')(mockState)).toBe(
        false,
      );
      // Unknown model returns false instead of throwing.
      expect(aiModelSelectors.isModelSupportImageOutput('missing', 'provider1')(mockState)).toBe(
        false,
      );
    });
  });

  describe('context window checks', () => {
    it('should check if model has context window tokens', () => {
      expect(aiModelSelectors.isModelHasContextWindowToken('model1', 'provider1')(mockState)).toBe(
        true,
      );
      expect(aiModelSelectors.isModelHasContextWindowToken('model4', 'provider2')(mockState)).toBe(
        false,
      );
    });

    it('should get model context window tokens', () => {
      expect(aiModelSelectors.modelContextWindowTokens('model1', 'provider1')(mockState)).toBe(
        4000,
      );
      expect(
        aiModelSelectors.modelContextWindowTokens('model4', 'provider2')(mockState),
      ).toBeUndefined();
    });

    it('should get the model compression threshold ratio', () => {
      const state = {
        ...mockState,
        enabledAiModels: [
          { ...mockState.enabledAiModels![0], compressionThresholdRatio: 0.75 },
          ...mockState.enabledAiModels!.slice(1),
        ],
      } as typeof mockState;

      expect(aiModelSelectors.modelCompressionThresholdRatio('model1', 'provider1')(state)).toBe(
        0.75,
      );
      expect(
        aiModelSelectors.modelCompressionThresholdRatio('model4', 'provider2')(mockState),
      ).toBeUndefined();
    });
  });

  describe('modelDisabledParams', () => {
    it('should return disabledParams when declared on the model card', () => {
      expect(aiModelSelectors.modelDisabledParams('model1', 'provider1')(mockState)).toEqual([
        'temperature',
        'top_p',
      ]);
    });

    it('should return undefined when the model has no settings', () => {
      expect(
        aiModelSelectors.modelDisabledParams('model4', 'provider2')(mockState),
      ).toBeUndefined();
    });

    it('should return undefined for an unknown model', () => {
      expect(
        aiModelSelectors.modelDisabledParams('missing', 'provider1')(mockState),
      ).toBeUndefined();
    });
  });

  describe('modelReasoningEffortSettings', () => {
    const effortState = (
      enabledAiModels: AIProviderStoreState['enabledAiModels'],
      builtinAiModelList: AIProviderStoreState['builtinAiModelList'] = [],
    ): AIProviderStoreState => ({ ...mockState, builtinAiModelList, enabledAiModels });

    it('takes an undeclared default from the same model under another provider', () => {
      const state = effortState(
        [
          {
            id: 'gpt-x',
            providerId: 'aihubmix',
            settings: { reasoningEffort: { levels: ['low', 'medium', 'high'] } },
            type: 'chat',
          },
        ] as AIProviderStoreState['enabledAiModels'],
        [
          {
            id: 'gpt-x',
            providerId: 'openai',
            settings: { reasoningEffort: { default: 'high', levels: ['low', 'medium', 'high'] } },
            type: 'chat',
          },
        ] as AIProviderStoreState['builtinAiModelList'],
      );

      expect(aiModelSelectors.modelReasoningEffortSettings('gpt-x', 'aihubmix')(state)).toEqual({
        default: 'high',
        levels: ['low', 'medium', 'high'],
      });
    });

    // The server reads only bundled cards and the current provider's row.
    it('ignores a default the user set on the same model under another provider', () => {
      const state = effortState([
        {
          id: 'gpt-x',
          providerId: 'aihubmix',
          settings: { reasoningEffort: { levels: ['low', 'medium', 'high'] } },
          type: 'chat',
        },
        {
          id: 'gpt-x',
          providerId: 'custom',
          settings: { reasoningEffort: { default: 'high', levels: ['low', 'medium', 'high'] } },
          type: 'chat',
        },
      ] as AIProviderStoreState['enabledAiModels']);

      expect(aiModelSelectors.modelReasoningEffortSettings('gpt-x', 'aihubmix')(state)).toEqual({
        default: 'medium',
        levels: ['low', 'medium', 'high'],
      });
    });

    // The runtime borrows the same model's control when the own card has none;
    // the UI must show that control, or it would hide a level that is sent.
    it('shows the same model’s control when the own card has none', () => {
      const state = effortState(
        [
          { id: 'gpt-x', providerId: 'lobehub', type: 'chat' },
        ] as AIProviderStoreState['enabledAiModels'],
        [
          {
            id: 'gpt-x',
            providerId: 'openai',
            settings: { reasoningEffort: { levels: ['low', 'medium', 'high'] } },
            type: 'chat',
          },
        ] as AIProviderStoreState['builtinAiModelList'],
      );

      expect(aiModelSelectors.modelReasoningEffortSettings('gpt-x', 'lobehub')(state)).toEqual({
        default: 'medium',
        levels: ['low', 'medium', 'high'],
      });
      expect(aiModelSelectors.isModelHasReasoningControls('gpt-x', 'lobehub')(state)).toBe(true);
    });
  });

  describe('saved model chat config', () => {
    const withModel = (extendParams: string[], saved?: object) =>
      ({
        builtinAiModelList: [],
        enabledAiModels: [{ id: 'm', providerId: 'p', settings: { extendParams } }],
        modelReasoningConfigMap: saved ? { 'p/m': saved } : {},
      }) as any;

    it('loads the config for a model whose only control is preserveThinking', () => {
      const state = withModel(['preserveThinking']);
      expect(aiModelSelectors.isModelHasReasoningControls('m', 'p')(state)).toBe(false);
      expect(aiModelSelectors.isModelHasChatConfig('m', 'p')(state)).toBe(true);
      expect(aiModelSelectors.isModelHasChatConfig('m', 'p')(withModel(['urlContext']))).toBe(
        false,
      );
    });

    it('loads the config for a thinking model that declares no control', () => {
      const state = {
        ...withModel([]),
        enabledAiModels: [{ abilities: { reasoning: true }, id: 'm', providerId: 'p' }],
      } as any;
      expect(aiModelSelectors.isModelHasPreserveThinking('m', 'p')(state)).toBe(true);
      expect(aiModelSelectors.isModelHasChatConfig('m', 'p')(state)).toBe(true);
    });

    it('keeps preserveThinking out of the agent params form', () => {
      const only = withModel(['preserveThinking']);
      expect(aiModelSelectors.isModelHasExtendParams('m', 'p')(only)).toBe(false);
      expect(aiModelSelectors.isModelHasNonReasoningExtendParams('m', 'p')(only)).toBe(false);

      const mixed = withModel(['preserveThinking', 'urlContext']);
      expect(aiModelSelectors.isModelHasExtendParams('m', 'p')(mixed)).toBe(true);
      expect(aiModelSelectors.isModelHasNonReasoningExtendParams('m', 'p')(mixed)).toBe(true);
    });

    it('drops mismatched thinking until the user turns it off', () => {
      const enabled = aiModelSelectors.isModelDropMismatchedThinkingEnabled('m', 'p');
      expect(enabled(withModel([]))).toBe(true);
      expect(enabled(withModel([], { preserveThinking: true }))).toBe(true);
      expect(enabled(withModel([], { dropMismatchedThinking: false }))).toBe(false);
    });

    it('shows preserveThinking on until the user turns it off, except on the official provider', () => {
      const enabled = (provider: string, saved?: object) =>
        aiModelSelectors.isModelPreserveThinkingEnabled(
          'm',
          provider,
        )({ modelReasoningConfigMap: saved ? { [`${provider}/m`]: saved } : {} } as any);

      expect(enabled('p')).toBe(true);
      expect(enabled('p', {})).toBe(true);
      expect(enabled('p', { preserveThinking: false })).toBe(false);
      expect(enabled('lobehub')).toBe(false);
      expect(enabled('lobehub', { preserveThinking: true })).toBe(true);
    });

    it('pins only the reasoning picks onto a new topic', () => {
      const state = withModel(['preserveThinking'], {
        dropMismatchedThinking: false,
        preserveThinking: true,
        reasoningEffort: 'high',
      });
      expect(aiModelSelectors.modelReasoningPin('m', 'p')(state)).toEqual({
        reasoningEffort: 'high',
      });
      expect(aiModelSelectors.isModelPreserveThinkingEnabled('m', 'p')(state)).toBe(true);
      expect(aiModelSelectors.modelReasoningPin('m', 'p')(withModel([]))).toEqual({});
    });
  });

  describe('getModelCard', () => {
    it('should find model in enabledAiModels first', () => {
      const state: AIProviderStoreState = {
        ...mockState,
        enabledAiModels: [
          {
            id: 'test-model',
            providerId: 'provider-a',
            displayName: 'Enabled Model A',
            abilities: {},
            type: 'chat',
            pricing: {
              units: [{ name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' }],
            },
          },
        ],
        builtinAiModelList: [
          {
            id: 'test-model',
            providerId: 'provider-a',
            displayName: 'Builtin Model A',
            abilities: {},
            type: 'chat',
          },
        ],
      };
      const result = aiModelSelectors.getModelCard('test-model', 'provider-a')(state);
      expect(result).toBeDefined();
      expect(result?.displayName).toBe('Enabled Model A');
      expect((result?.pricing?.units?.[0] as any)?.rate).toBe(1);
    });

    it('should fallback to builtinAiModelList if not in enabledAiModels', () => {
      const state: AIProviderStoreState = {
        ...mockState,
        enabledAiModels: [],
        builtinAiModelList: [
          {
            id: 'test-model',
            providerId: 'provider-a',
            displayName: 'Builtin Model A',
            abilities: {},
            type: 'chat',
          },
        ],
      };
      const result = aiModelSelectors.getModelCard('test-model', 'provider-a')(state);
      expect(result).toBeDefined();
      expect(result?.displayName).toBe('Builtin Model A');
    });

    it('should return undefined if model is not found in either list', () => {
      const result = aiModelSelectors.getModelCard('non-existent', 'provider-a')(mockState);
      expect(result).toBeUndefined();
    });
  });

  describe('modelChatImageResolutions', () => {
    const resolutionState = (
      enabledAiModels: AIProviderStoreState['enabledAiModels'],
    ): AIProviderStoreState => ({ ...mockState, enabledAiModels });

    it("offers the chat card's parameters.resolution levels", () => {
      const state = resolutionState([
        {
          id: 'gemini-nano-banana-3',
          parameters: { resolution: { default: '1K', enum: ['1K', '2K', '4K', '8K'] } },
          providerId: 'google',
          type: 'chat',
        },
      ] as AIProviderStoreState['enabledAiModels']);

      expect(
        aiModelSelectors.modelChatImageResolutions('gemini-nano-banana-3', 'google')(state),
      ).toEqual(['1K', '2K', '4K', '8K']);
    });

    it('falls back to 1K / 2K / 4K for a card without a list', () => {
      const state = resolutionState([
        { id: 'gemini-nano-banana-2.1', providerId: 'google', type: 'chat' },
      ] as AIProviderStoreState['enabledAiModels']);

      expect(
        aiModelSelectors.modelChatImageResolutions('gemini-nano-banana-2.1', 'google')(state),
      ).toEqual(['1K', '2K', '4K']);
    });
  });
});
