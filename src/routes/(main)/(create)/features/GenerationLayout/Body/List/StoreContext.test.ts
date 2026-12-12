import { act, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import {
  GenerationTopicStoreProvider,
  type GenerationTopicStoreSlice,
  useIsActiveGenerationTopic,
} from './StoreContext';

describe('useIsActiveGenerationTopic', () => {
  it('updates the selected flags without rendering subscribers whose selection stays false', () => {
    const useStore = create<GenerationTopicStoreSlice>((set) => ({
      activeGenerationTopicId: 'first',
      generationTopics: [],
      loadingGenerationTopicIds: [],
      openNewGenerationTopic: vi.fn(),
      removeGenerationTopic: vi.fn(),
      setGenerationTopicVisibility: vi.fn(),
      setNewGenerationTopicVisibility: vi.fn(),
      switchGenerationTopic: (id) => set({ activeGenerationTopicId: id }),
      useFetchGenerationTopics: vi.fn(),
    }));
    const value = { namespace: 'image', useStore } as const;
    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(GenerationTopicStoreProvider, { value }, children);

    const first = renderHook(() => useIsActiveGenerationTopic('first'), { wrapper });
    const second = renderHook(() => useIsActiveGenerationTopic('second'), { wrapper });
    const renderOther = vi.fn(() => useIsActiveGenerationTopic('other'));
    const other = renderHook(renderOther, { wrapper });

    expect(first.result.current).toBe(true);
    expect(second.result.current).toBe(false);
    renderOther.mockClear();

    act(() => useStore.getState().switchGenerationTopic('second'));

    expect(first.result.current).toBe(false);
    expect(second.result.current).toBe(true);
    expect(other.result.current).toBe(false);
    expect(renderOther).not.toHaveBeenCalled();
  });
});
