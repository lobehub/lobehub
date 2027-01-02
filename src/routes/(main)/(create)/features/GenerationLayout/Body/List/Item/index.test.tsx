import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { type ImageGenerationTopic } from '@/types/generation';

import { GenerationTopicStoreProvider, type GenerationTopicStoreSlice } from '../StoreContext';
import TopicItem from './index';

const renders = vi.hoisted(() => new Map<string, number>());

vi.mock('./GridItem', () => ({
  default: ({ topic, isActive }: { isActive?: boolean; topic: ImageGenerationTopic }) => {
    renders.set(topic.id, (renders.get(topic.id) ?? 0) + 1);
    return <div data-active={String(!!isActive)} data-testid={topic.id} />;
  },
}));

vi.mock('./ListItem', () => ({ default: () => null }));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => undefined,
}));

vi.mock('@/hooks/useResourceManageable', () => ({
  useResourceManageable: () => true,
}));

vi.mock('@/features/VisibilityConfirmContent', () => ({ default: () => null }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const topics = Array.from(
  { length: 50 },
  (_, i) => ({ id: `topic-${i}`, title: `Topic ${i}` }) as ImageGenerationTopic,
);

const createStore = () =>
  create<GenerationTopicStoreSlice>()((set) => ({
    activeGenerationTopicId: 'topic-0',
    generationTopics: topics,
    loadingGenerationTopicIds: [],
    openNewGenerationTopic: vi.fn(),
    refreshGenerationTopics: vi.fn().mockResolvedValue(undefined),
    removeGenerationTopic: vi.fn(),
    setGenerationTopicVisibility: vi.fn(),
    setNewGenerationTopicVisibility: vi.fn(),
    switchGenerationTopic: (id) => set({ activeGenerationTopicId: id }),
    useFetchGenerationTopics: vi.fn() as any,
  }));

describe('Generation TopicItem', () => {
  beforeEach(() => {
    renders.clear();
  });

  it('re-renders only the previous and the next row on a topic switch', () => {
    const useStore = createStore();

    const { getByTestId } = render(
      <GenerationTopicStoreProvider value={{ namespace: 'image', useStore }}>
        {topics.map((topic) => (
          <TopicItem key={topic.id} topic={topic} />
        ))}
      </GenerationTopicStoreProvider>,
    );

    expect(getByTestId('topic-0').dataset.active).toBe('true');
    renders.clear();

    act(() => {
      useStore.getState().switchGenerationTopic('topic-42');
    });

    expect([...renders.keys()].sort()).toEqual(['topic-0', 'topic-42']);
    expect(getByTestId('topic-0').dataset.active).toBe('false');
    expect(getByTestId('topic-42').dataset.active).toBe('true');
  });
});
