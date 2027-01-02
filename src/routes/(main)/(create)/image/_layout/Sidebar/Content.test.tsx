import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import GridItem from '@/routes/(main)/(create)/features/GenerationLayout/Body/List/Item/GridItem';
import ListItem from '@/routes/(main)/(create)/features/GenerationLayout/Body/List/Item/ListItem';
import {
  GenerationTopicStoreProvider,
  type GenerationTopicStoreSlice,
} from '@/routes/(main)/(create)/features/GenerationLayout/Body/List/StoreContext';

import ImageSidebarContent from './Content';

const mocks = vi.hoisted(() => ({
  activeWorkspaceId: null as null | string,
  generationTopics: [] as unknown[],
  updateSystemStatus: vi.fn(),
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => mocks.activeWorkspaceId,
}));

vi.mock('@/libs/swr/useCacheScope', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCacheScope: () => 'user:personal',
  isScopeTrusted: () => true,
}));

vi.mock('@/features/NavPanel/SideBarLayout', () => {
  const MockSideBarLayout = ({ body, header }: { body?: ReactNode; header?: ReactNode }) => {
    const [initialBody] = useState(body);

    return (
      <div>
        <div data-testid="sidebar-header">{header}</div>
        <div data-testid="sidebar-body">{initialBody}</div>
      </div>
    );
  };

  return { default: MockSideBarLayout };
});

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: any) =>
    selector({
      updateSystemStatus: mocks.updateSystemStatus,
    }),
}));

vi.mock('@/store/global/selectors', () => ({
  systemStatusSelectors: {
    imageTopicViewMode: () => 'list',
  },
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: any) => selector({ isLogin: true }),
}));

vi.mock('@/store/user/slices/auth/selectors', () => ({
  authSelectors: {
    isLogin: (s: any) => s.isLogin,
  },
}));

vi.mock('@/store/image', () => ({
  useImageStore: (selector: any) =>
    selector({
      generationTopics: mocks.generationTopics,
      openNewGenerationTopic: vi.fn(),
      setNewGenerationTopicVisibility: vi.fn(),
      useFetchGenerationTopics: vi.fn(),
    }),
}));

vi.mock('@/store/image/slices/generationTopic/selectors', () => ({
  generationTopicSelectors: {
    generationTopics: (s: any) => s.generationTopics,
  },
}));

vi.mock('@/routes/(main)/(create)/features/GenerationLayout/Body/List', () => ({
  default: ({ visibility }: { visibility?: 'private' | 'public' }) => (
    <div data-testid={`topic-list-${visibility ?? 'all'}`} />
  ),
}));

vi.mock('@/routes/(main)/(create)/features/GenerationLayout/Header', () => ({
  default: () => <div>image header</div>,
}));

describe('ImageSidebarContent', () => {
  beforeEach(() => {
    mocks.activeWorkspaceId = null;
    mocks.generationTopics = [];
    mocks.updateSystemStatus.mockClear();
  });

  it('splits generation topics into private and workspace roots in workspace mode', () => {
    mocks.activeWorkspaceId = 'workspace-1';
    mocks.generationTopics = [
      { id: 'private-topic', title: 'Private', visibility: 'private' },
      { id: 'public-topic', title: 'Public', visibility: 'public' },
      { id: 'legacy-topic', title: 'Legacy' },
    ];

    render(<ImageSidebarContent />);

    expect(screen.getByText('topic.privateTitle 1')).toBeInTheDocument();
    expect(screen.getByText('topic.workspaceTitle 2')).toBeInTheDocument();
    expect(screen.getByTestId('topic-list-private')).toBeInTheDocument();
    expect(screen.getByTestId('topic-list-public')).toBeInTheDocument();
  });

  it('keeps a single generation topic root in personal mode', () => {
    mocks.generationTopics = [
      { id: 'private-topic', title: 'Private', visibility: 'private' },
      { id: 'public-topic', title: 'Public', visibility: 'public' },
    ];

    render(<ImageSidebarContent />);

    expect(screen.getByText('topic.title 2')).toBeInTheDocument();
    expect(screen.getByTestId('topic-list-all')).toBeInTheDocument();
    expect(screen.queryByText(/topic.privateTitle/)).not.toBeInTheDocument();
    expect(screen.queryByText(/topic.workspaceTitle/)).not.toBeInTheDocument();
  });
});

describe('generation topic covers', () => {
  it.each([
    { Item: GridItem, media: 'image', view: 'grid' },
    { Item: ListItem, media: 'image', view: 'list' },
    { Item: GridItem, media: 'music', view: 'grid' },
    { Item: ListItem, media: 'music', view: 'list' },
    { Item: GridItem, media: 'video', view: 'grid' },
    { Item: ListItem, media: 'video', view: 'list' },
  ] as const)(
    'restores two expired $media covers in $view without remounting the sidebar',
    async ({ Item, media }) => {
      const ids = ['first', 'second'];
      const signedCover = (id: string, date: string) =>
        `https://storage.example.com/${id}.webp?X-Amz-Date=${date}&X-Amz-Expires=1&X-Amz-Signature=test`;
      const expired = (id: string) => signedCover(id, '20200101T000000Z');
      const renewed = (id: string) => signedCover(id, '20990101T000000Z');
      const { promise: pendingRefresh, resolve: finishRefresh } = Promise.withResolvers<void>();
      const now = new Date();
      const useStore = create<GenerationTopicStoreSlice>((set) => ({
        activeGenerationTopicId: null,
        generationTopics: ids.map((id) => ({
          coverUrl: expired(id),
          createdAt: now,
          id,
          title: id,
          updatedAt: now,
        })),
        loadingGenerationTopicIds: [],
        openNewGenerationTopic: vi.fn(),
        refreshGenerationTopics: vi.fn(async () => {
          await pendingRefresh;
          set((state) => ({
            generationTopics: state.generationTopics.map((topic) => ({
              ...topic,
              coverUrl: renewed(topic.id),
            })),
          }));
        }),
        removeGenerationTopic: vi.fn(),
        setGenerationTopicVisibility: vi.fn(),
        setNewGenerationTopicVisibility: vi.fn(),
        switchGenerationTopic: vi.fn(),
        useFetchGenerationTopics: vi.fn(),
      }));

      function TopicCovers() {
        const topics = useStore((state) => state.generationTopics);
        return (
          <GenerationTopicStoreProvider value={{ namespace: media, useStore }}>
            <div data-testid="topic-covers">
              {topics.map((topic) => (
                <Item
                  isActive={false}
                  isLoading={false}
                  isUpdating={false}
                  key={topic.id}
                  topic={topic}
                  onClick={vi.fn()}
                  onDelete={vi.fn()}
                />
              ))}
            </div>
          </GenerationTopicStoreProvider>
        );
      }

      render(<TopicCovers />);
      const sidebar = screen.getByTestId('topic-covers');
      const images = () => Array.from(sidebar.querySelectorAll('img'));
      expect(images().map((image) => image.src)).toEqual(ids.map(expired));

      for (const image of images()) fireEvent.error(image);
      expect(images()).toHaveLength(0);
      const { refreshGenerationTopics } = useStore.getState();
      expect(refreshGenerationTopics).toHaveBeenCalledTimes(1);

      await act(async () => finishRefresh());
      expect(screen.getByTestId('topic-covers')).toBe(sidebar);
      expect(images().map((image) => image.src)).toEqual(ids.map(renewed));
      expect(refreshGenerationTopics).toHaveBeenCalledTimes(1);

      // A second cover expires in transit. Only the cover that loaded can recover again.
      const [loaded, expiredAgain] = images();
      fireEvent.load(loaded);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2099, 0, 1, 0, 0, 2));
      try {
        await act(async () => {
          fireEvent.error(expiredAgain);
        });
        expect(refreshGenerationTopics).toHaveBeenCalledTimes(1);

        await act(async () => {
          fireEvent.error(loaded);
        });
        expect(refreshGenerationTopics).toHaveBeenCalledTimes(2);
      } finally {
        clock.mockRestore();
      }
    },
  );
});
