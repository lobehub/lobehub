/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TopicList from './index';

const pushMock = vi.hoisted(() => vi.fn());
const closeAllTopicsDrawerMock = vi.hoisted(() => vi.fn());
const permissionMock = vi.hoisted(() => ({
  create_content: true,
}));
const chatStoreStateMock = vi.hoisted(() => ({
  activeAgentId: 'agent-1',
  activeThreadId: undefined as string | undefined,
  activeTopicId: undefined as string | undefined,
  allTopicsDrawerOpen: false,
  closeAllTopicsDrawer: closeAllTopicsDrawerMock,
  hasMore: true,
  isExpandingPageSize: false,
  isUndefinedTopics: false,
  topicLength: 0,
  topics: [] as Array<{ id: string; title: string; updatedAt: number }>,
}));
const skeletonRenderCount = vi.hoisted(() => ({ value: 0 }));
const userStoreStateMock = vi.hoisted(() => ({
  topicIncludeCompleted: false,
  topicSortBy: 'updatedAt',
}));

const channelMock = vi.hoisted(() => ({ enabled: true, sources: ['chat', 'bot'] as string[] }));
const groupModeMock = vi.hoisted(() => ({ mode: 'flat' }));
const channelRunTopicsMock = vi.hoisted(() => ({
  enabledCalls: [] as boolean[],
  topics: [] as Array<{
    channel: { id: string; projectId: null; title: string };
    createdAt: Date;
    id: string;
    updatedAt: Date;
  }>,
}));

vi.mock('@/features/ChannelRunTopics/useChannelRunTopics', () => ({
  useChannelRunTopics: (_agentId: string, enabled: boolean) => {
    channelRunTopicsMock.enabledCalls.push(enabled);
    return {
      error: undefined,
      loading: false,
      retry: vi.fn(),
      topics: enabled ? channelRunTopicsMock.topics : [],
    };
  },
}));

vi.mock('@/features/ChannelRunTopics/ChannelRunTopicItem', () => ({
  default: ({ showChannel, topic }: { showChannel?: boolean; topic: { id: string } }) => (
    <div data-show-channel={String(!!showChannel)} data-testid={`channel-run-${topic.id}`} />
  ),
}));

vi.mock('@/hooks/useChannelSidebarEnabled', () => ({
  useChannelSidebarEnabled: () => channelMock.enabled,
}));

vi.mock('../hooks/useAgentTopicSources', () => ({
  useAgentTopicSources: () => ({ sources: channelMock.sources }),
}));

vi.mock('@/features/ChannelRunTopics/TopicListGroups', () => ({
  default: ({ agentId }: { agentId: string }) => <div data-testid={`channel-groups-${agentId}`} />,
}));

vi.mock('./TopicListSkeleton', () => ({
  default: () => {
    skeletonRenderCount.value += 1;
    return <div data-testid="topic-list-skeleton" />;
  },
}));

vi.mock('@/features/NavPanel/components/EmptyNavItem', () => ({
  default: ({
    disabled,
    onClick,
    title,
  }: {
    disabled?: boolean;
    onClick: () => void;
    title: string;
  }) => (
    <button disabled={disabled} type="button" onClick={disabled ? undefined : onClick}>
      {title}
    </button>
  ),
}));

vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({ onClick, title }: { onClick: () => void; title: string }) => (
    <button type="button" onClick={onClick}>
      {title}
    </button>
  ),
}));

vi.mock('@/features/NavPanel/components/SkeletonList', () => ({
  default: () => <div data-testid="skeleton-list" />,
}));

vi.mock('@/hooks/useFetchChatTopics', () => ({
  useFetchChatTopics: vi.fn(),
}));

vi.mock('@/hooks/useFetchActiveTopicDetail', () => ({
  useFetchActiveTopicDetail: vi.fn(),
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: (action: 'create_content') => ({
    allowed: permissionMock[action],
    reason: permissionMock[action] ? '' : 'requires member',
  }),
}));

vi.mock('@/hooks/useQueryRoute', () => ({
  useQueryRoute: () => ({
    push: pushMock,
  }),
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: typeof chatStoreStateMock) => unknown) =>
    selector(chatStoreStateMock),
}));

vi.mock('@/store/chat/selectors', () => ({
  operationSelectors: { visiblyRunningTopicIds: () => [] },
  topicSelectors: {
    currentTopicLength: (state: { topicLength: number }) => state.topicLength,
    displayTopicsForSidebar: () => (state: typeof chatStoreStateMock) => state.topics,
    hasMoreTopicsForSidebar: (state: typeof chatStoreStateMock) => state.hasMore,
    isExpandingPageSize: (state: typeof chatStoreStateMock) => state.isExpandingPageSize,
    isUndefinedTopics: (state: { isUndefinedTopics: boolean }) => state.isUndefinedTopics,
  },
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: { topicPageSize: number }) => unknown) =>
    selector({ topicPageSize: 20 }),
}));

vi.mock('@/store/global/selectors', () => ({
  systemStatusSelectors: {
    topicPageSize: (state: { topicPageSize: number }) => state.topicPageSize,
  },
}));

vi.mock('@/store/user', () => ({
  getUserStoreState: () => userStoreStateMock,
  useUserStore: (selector: (state: typeof userStoreStateMock) => unknown) =>
    selector(userStoreStateMock),
}));

vi.mock('@/store/user/selectors', () => ({
  authSelectors: { isLoaded: () => true },
  preferenceSelectors: {
    topicIncludeCompleted: (state: { topicIncludeCompleted: boolean }) =>
      state.topicIncludeCompleted,
    topicSortBy: (state: { topicSortBy: string }) => state.topicSortBy,
  },
  userProfileSelectors: { userId: () => 'test-user-id' },
}));

vi.mock('@/hooks/useTopicOnlyMine', () => ({ useTopicOnlyMine: () => false }));

vi.mock('../AllTopicsDrawer', () => ({
  default: ({ open }: { open: boolean }) => (
    <div data-open={String(open)} data-testid="all-topics-drawer" />
  ),
}));

vi.mock('../hooks/useAgentTopicGroupMode', () => ({
  useAgentTopicGroupMode: () => ({ topicGroupMode: groupModeMock.mode }),
}));

vi.mock('../TopicListContent/ByProjectMode', () => ({
  default: () => <div data-testid="by-project-mode" />,
}));

vi.mock('../TopicListContent/ByTimeMode', () => ({
  default: () => <div data-testid="by-time-mode" />,
}));

vi.mock('./Item', () => ({
  default: ({ id }: { id: string }) => <div data-testid={`topic-item-${id}`} />,
}));

describe('Agent topic list', () => {
  beforeEach(() => {
    pushMock.mockReset();
    closeAllTopicsDrawerMock.mockReset();
    permissionMock.create_content = true;
    chatStoreStateMock.hasMore = true;
    chatStoreStateMock.isExpandingPageSize = false;
    chatStoreStateMock.isUndefinedTopics = false;
    chatStoreStateMock.topicLength = 0;
    chatStoreStateMock.topics = [];
    skeletonRenderCount.value = 0;
    channelMock.enabled = true;
    channelMock.sources = ['chat', 'bot'];
    groupModeMock.mode = 'flat';
    channelRunTopicsMock.enabledCalls = [];
    channelRunTopicsMock.topics = [];
  });

  // The route loader seeds the persisted page before this mounts
  // (`agentChatTopicListLoader`), so a mount frame that shows the loading
  // placeholder is exactly the flash this must not reintroduce.
  it('renders the list on the mount commit when the session bucket already exists', () => {
    render(<TopicList />);

    expect(skeletonRenderCount.value).toBe(0);
    expect(screen.getByTestId('all-topics-drawer')).toBeInTheDocument();
  });

  it('keeps the skeleton for a session whose bucket has not landed yet', () => {
    chatStoreStateMock.isUndefinedTopics = true;

    render(<TopicList />);

    expect(screen.getByTestId('topic-list-skeleton')).toBeInTheDocument();
  });

  it('opens the agent chat route from the empty start topic entry', () => {
    render(<TopicList />);

    fireEvent.click(screen.getByRole('button', { name: 'actions.addNewTopic' }));

    expect(pushMock).toHaveBeenCalledWith('/agent/agent-1');
  });

  it('disables the empty start topic entry for workspace viewers', () => {
    permissionMock.create_content = false;

    render(<TopicList />);

    const startButton = screen.getByRole('button', { name: 'actions.addNewTopic' });
    expect(startButton).toBeDisabled();

    fireEvent.click(startButton);

    expect(pushMock).not.toHaveBeenCalled();
  });

  it('opens all agent topics from the view-all entry', () => {
    render(<TopicList />);

    fireEvent.click(screen.getByRole('button', { name: 'topic.viewAll' }));

    expect(pushMock).toHaveBeenCalledWith('/agent/agent-1/topics');
  });

  it('places Channel runs among the topics by time in flat mode, without trailing groups', () => {
    chatStoreStateMock.topicLength = 2;
    chatStoreStateMock.topics = [
      { id: 'own-new', title: 'Own new', updatedAt: Date.UTC(2026, 0, 3) },
      { id: 'own-old', title: 'Own old', updatedAt: Date.UTC(2026, 0, 1) },
    ];
    channelRunTopicsMock.topics = [
      {
        channel: { id: 'chn-1', projectId: null, title: 'general' },
        createdAt: new Date(Date.UTC(2026, 0, 2)),
        id: 'run-mid',
        updatedAt: new Date(Date.UTC(2026, 0, 2)),
      },
    ];

    const { container, unmount } = render(<TopicList />);
    // Not picked: no Channel runs at all, and nothing is fetched for them.
    expect(screen.queryByTestId('channel-run-run-mid')).toBeNull();
    expect(channelRunTopicsMock.enabledCalls.every((enabled) => !enabled)).toBe(true);
    unmount();

    channelMock.sources = ['chat', 'channel', 'bot'];
    render(<TopicList />);

    const order = [
      ...document.querySelectorAll('[data-testid^="topic-item-"], [data-testid^="channel-run-"]'),
    ].map((node) => node.getAttribute('data-testid'));
    expect(order).toEqual(['topic-item-own-new', 'channel-run-run-mid', 'topic-item-own-old']);
    expect(screen.getByTestId('channel-run-run-mid')).toHaveAttribute('data-show-channel', 'true');
    expect(screen.queryByTestId('channel-groups-agent-1')).toBeNull();
    expect(container).toBeTruthy();
  });

  it('keeps the Channel groups after the list in modes with no time axis', () => {
    groupModeMock.mode = 'byProject';
    channelMock.sources = ['chat', 'channel', 'bot'];
    render(<TopicList />);

    expect(screen.getByTestId('channel-groups-agent-1')).toBeInTheDocument();
    // The trailing groups read their own list; the inline read stays off.
    expect(channelRunTopicsMock.enabledCalls.every((enabled) => !enabled)).toBe(true);
  });

  it('hides the Channel groups where channels are off, even when the source stays picked', () => {
    channelMock.enabled = false;
    channelMock.sources = ['chat', 'channel'];

    render(<TopicList />);

    expect(screen.queryByTestId('channel-groups-agent-1')).toBeNull();
  });
});
