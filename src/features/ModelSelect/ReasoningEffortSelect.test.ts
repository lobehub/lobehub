import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AiInfraModule from '@/store/aiInfra';

import { useHasReasoningEffortSelect } from './ReasoningEffortSelect';

interface TestModelItem {
  displayName?: string;
  id: string;
  providerId: string;
  settings?: {
    extendParams?: string[];
    reasoningEffort?: { default?: string; levels: string[] };
  };
}

const testState = vi.hoisted(() => ({
  builtinAiModelList: [] as TestModelItem[],
  enabledAiModels: [] as TestModelItem[],
}));

vi.mock('@/store/aiInfra', async (importOriginal) => {
  const actual = await importOriginal<typeof AiInfraModule>();
  return {
    ...actual,
    useAiInfraStore: (selector: (s: typeof testState) => unknown) => selector(testState),
  };
});

describe('useHasReasoningEffortSelect', () => {
  beforeEach(() => {
    testState.builtinAiModelList = [];
    testState.enabledAiModels = [
      {
        displayName: 'Auto',
        id: 'auto',
        providerId: 'lobehub',
      },
      {
        displayName: 'GPT-4o',
        id: 'gpt-4o',
        providerId: 'openai',
      },
      {
        displayName: 'GPT-5',
        id: 'gpt-5',
        providerId: 'openai',
        settings: {
          reasoningEffort: { default: 'medium', levels: ['low', 'medium', 'high'] },
        },
      },
      {
        displayName: 'Mode Only',
        id: 'mode-only',
        providerId: 'lobehub',
        settings: {
          extendParams: ['reasoningMode'],
        },
      },
    ];
  });

  it('returns false for Auto mode', () => {
    const { result } = renderHook(() => useHasReasoningEffortSelect('auto', 'lobehub'));

    expect(result.current).toBe(false);
  });

  it('returns false for a model without reasoning controls', () => {
    const { result } = renderHook(() => useHasReasoningEffortSelect('gpt-4o', 'openai'));

    expect(result.current).toBe(false);
  });

  it('returns false when model or provider is missing', () => {
    expect(renderHook(() => useHasReasoningEffortSelect(undefined, 'openai')).result.current).toBe(
      false,
    );
    expect(renderHook(() => useHasReasoningEffortSelect('gpt-5', undefined)).result.current).toBe(
      false,
    );
    expect(renderHook(() => useHasReasoningEffortSelect('gpt-5', '')).result.current).toBe(false);
  });

  it('returns true when the model exposes reasoning effort levels', () => {
    const { result } = renderHook(() => useHasReasoningEffortSelect('gpt-5', 'openai'));

    expect(result.current).toBe(true);
  });

  it('returns true when the model exposes reasoning mode', () => {
    const { result } = renderHook(() => useHasReasoningEffortSelect('mode-only', 'lobehub'));

    expect(result.current).toBe(true);
  });
});
