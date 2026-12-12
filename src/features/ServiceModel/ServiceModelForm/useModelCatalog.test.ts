import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useModelName, useModelOptions } from './useModelCatalog';

const { guard, state } = vi.hoisted(() => ({
  guard: { current: {} as { isModelHidden?: (model: string, provider: string) => boolean } },
  state: {
    aiProviderRuntimeConfig: {},
    builtinAiModelList: [],
    enabledAiModels: [],
    enabledAiProviders: [],
    enabledChatModelList: [
      {
        children: [
          { abilities: { vision: true }, displayName: 'Mini', id: 'mini' },
          { abilities: { vision: true }, displayName: 'Opus', id: 'opus' },
        ],
        id: 'lobehub',
        name: 'LobeHub',
      },
      { children: [{ abilities: {}, id: 'gpt' }], id: 'openai', name: 'OpenAI' },
    ],
  },
}));

vi.mock('@/store/aiInfra', () => ({
  aiProviderSelectors: { enabledAsrModelList: () => [], enabledEmbeddingModelList: () => [] },
  useAiInfraStore: (selector: (s: typeof state) => unknown) => selector(state),
}));
vi.mock('@/business/client/hooks/useBusinessModelListGuard', () => ({
  useBusinessModelListGuard: () => guard.current,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./ModelLabel', () => ({ default: () => null }));

const values = (kind: 'chat' | 'vision') => {
  const { result } = renderHook(() => useModelOptions(kind));
  return (result.current.groups as { options: { value: string }[] }[]).flatMap((group) =>
    group.options.map((option) => option.value),
  );
};

describe('useModelOptions', () => {
  beforeEach(() => {
    guard.current = {};
  });

  it('offers every enabled chat model without a hiding policy', () => {
    expect(values('chat')).toEqual(['lobehub/mini', 'lobehub/opus', 'openai/gpt']);
  });

  it('leaves out chat and vision models the business policy hides', () => {
    guard.current = {
      isModelHidden: (model, provider) => provider === 'lobehub' && model === 'opus',
    };

    expect(values('chat')).toEqual(['lobehub/mini', 'openai/gpt']);
    expect(values('vision')).toEqual(['lobehub/mini']);
  });
});

describe('useModelName', () => {
  it('names a model by its provider when two providers serve the same model id', () => {
    const chat = state.enabledChatModelList;
    state.enabledChatModelList = [
      { children: [{ abilities: {}, displayName: 'Qwen (A)', id: 'qwen' }], id: 'a', name: 'A' },
      { children: [{ abilities: {}, displayName: 'Qwen (B)', id: 'qwen' }], id: 'b', name: 'B' },
    ];
    try {
      const { result } = renderHook(() => useModelName());

      expect(result.current({ model: 'qwen', provider: 'a' })).toBe('Qwen (A)');
      expect(result.current({ model: 'qwen', provider: 'b' })).toBe('Qwen (B)');
      expect(result.current({ model: 'qwen', provider: 'other' })).toBe('Qwen (B)');
      expect(result.current({ model: 'unknown', provider: 'a' })).toBe('unknown');
    } finally {
      state.enabledChatModelList = chat;
    }
  });

  it('does not let a namespaced model id shadow a provider-qualified name', () => {
    const chat = state.enabledChatModelList;
    state.enabledChatModelList = [
      {
        children: [{ abilities: {}, displayName: 'Qwen Direct', id: 'q-27b' }],
        id: 'qwen',
        name: 'Qwen',
      },
      {
        children: [{ abilities: {}, displayName: 'Qwen via Groq', id: 'qwen/q-27b' }],
        id: 'groq',
        name: 'Groq',
      },
    ];
    try {
      const { result } = renderHook(() => useModelName());

      expect(result.current({ model: 'q-27b', provider: 'qwen' })).toBe('Qwen Direct');
      expect(result.current({ model: 'qwen/q-27b', provider: 'groq' })).toBe('Qwen via Groq');
    } finally {
      state.enabledChatModelList = chat;
    }
  });
});
