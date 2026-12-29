/**
 * @vitest-environment happy-dom
 */
import { TOPIC_DRAG_MIME } from '@lobechat/const';
import type { ChannelRunTopicSource } from '@lobechat/types';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DragEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TOPIC_STATUS_VISUALS } from '@/components/ExecutionStatus';
import * as gatewayMode from '@/helpers/gatewayMode';
import { useBriefStore } from '@/store/brief';
import type { BriefItem } from '@/store/brief/types';

import { TopicListScopeContext } from '../../TopicListScope';
import TopicItem from './index';
import type * as MetaCardData from './metaCardData';

const scopedTopicMock = vi.hoisted(() => ({
  value: undefined as
    { agentId: string; agentAvatar?: string | null; agentName: string } | undefined,
}));
const useTopicNavigationMock = vi.hoisted(() => vi.fn());
const prefetchMessagesMock = vi.hoisted(() => vi.fn());
const useTopicItemDropdownMenuMock = vi.hoisted(() => vi.fn(() => ({ dropdownMenu: () => [] })));
const activeTopicIdMock = vi.hoisted(() => ({ value: undefined as string | undefined }));
const agentRuntimeRunningMock = vi.hoisted(() => ({ value: false }));
const runningStartTimeMock = vi.hoisted(() => ({ value: undefined as number | undefined }));
const topicUnreadCompletedMock = vi.hoisted(() => ({ value: false }));
const onlyMineMock = vi.hoisted(() => ({ value: false }));
const currentUserIdMock = vi.hoisted(() => ({ value: 'user-1' as string | undefined }));
const showRunningTimeMock = vi.hoisted(() => ({ value: true }));
const hasDraftMock = vi.hoisted(() => ({ value: false }));
const isDesktopMock = vi.hoisted(() => ({ value: false }));
const renameMock = vi.hoisted(() => ({
  autoRename: vi.fn(),
  canRename: true,
  openRename: vi.fn(),
  saveTitle: vi.fn(),
}));
const electronTabMocks = vi.hoisted(() => ({
  activateTab: vi.fn(),
  addNewTab: vi.fn(),
  addTab: vi.fn(),
}));
const topicMetaCardMock = vi.hoisted(() => ({
  value: undefined as { branch?: string } | undefined,
}));

// Assertions key on the raw lucide displayName, which the real Icon does not
// expose in the DOM.
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Icon: ({ icon }: { icon?: { displayName?: string } }) => (
    <div data-icon={icon?.displayName} data-testid="topic-item-icon" />
  ),
}));

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

vi.mock('motion/react-m', () => ({
  div: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <div {...props}>{children}</div>
  ),
  span: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <span {...props}>{children}</span>
  ),
}));

vi.mock('../../useScopedTopics', () => ({ useScopedTopic: () => scopedTopicMock.value }));

vi.mock('@/const/version', () => ({
  get isDesktop() {
    return isDesktopMock.value;
  },
}));
vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({
    actions,
    active,
    description,
    draggable,
    extra,
    href,
    icon,
    onClick,
    onDoubleClick,
    onDragStart,
    onKeyDown,
    onPointerEnter,
    slots,
    tabIndex,
    title,
    ...rest
  }: {
    actions?: ReactNode | (() => ReactNode);
    active?: boolean;
    description?: ReactNode;
    draggable?: boolean;
    extra?: ReactNode;
    href?: string;
    icon?: ReactNode;
    onClick?: (event: MouseEvent) => void;
    onDoubleClick?: (event: MouseEvent) => void;
    onDragStart?: (event: DragEvent) => void;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
    onPointerEnter?: () => void;
    tabIndex?: number;
    [key: `data-${string}`]: unknown;
    slots?: { iconBelow?: ReactNode; titlePrefix?: ReactNode };
    title?: ReactNode;
  }) => (
    <div
      data-active={String(active)}
      data-href={href}
      data-testid="nav-item"
      data-topic-row={(rest as Record<string, unknown>)['data-topic-row'] as string | undefined}
      draggable={draggable}
      tabIndex={tabIndex}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onDragStart={onDragStart}
      onKeyDown={onKeyDown}
      onPointerEnter={onPointerEnter}
    >
      <div data-testid="nav-item-leading">
        {icon}
        {slots?.iconBelow}
      </div>
      <div data-testid="nav-item-title">
        {slots?.titlePrefix}
        {title}
      </div>
      {description}
      {extra}
      <div data-nav-item-actions="">{typeof actions === 'function' ? actions() : actions}</div>
    </div>
  ),
}));
vi.mock('@/components/RingLoading', () => ({
  default: () => <div data-testid="ring-loading" />,
}));
vi.mock('@/features/ChatInput/ControlBar/DirIcon', () => ({
  default: () => <span data-testid="dir-icon" />,
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => 'team',
}));
vi.mock('@/features/ChatInput/draftStorage', () => ({
  useHasDraft: () => hasDraftMock.value,
}));
vi.mock('@/features/AgentChannel/const', () => ({
  getPlatformIcon: () => null,
}));
vi.mock('@/store/agent', () => ({
  // `agentMap` is read by `agentSelectors.currentAgentVisibility`.
  useAgentStore: (
    selector: (state: {
      activeAgentId: string;
      agentMap: Record<string, unknown>;
      builtinAgentIdMap: Record<string, string>;
    }) => unknown,
  ) =>
    selector({
      activeAgentId: 'agt_test',
      agentMap: { agt_test: { visibility: 'public' } },
      builtinAgentIdMap: {},
    }),
}));
vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/user/selectors', () => ({
  preferenceSelectors: { topicShowRunningTime: () => showRunningTimeMock.value },
  userProfileSelectors: { userId: () => currentUserIdMock.value },
}));
vi.mock('@/hooks/useTopicOnlyMine', () => ({ useTopicOnlyMine: () => onlyMineMock.value }));
vi.mock('@/features/ChannelRunTopics/RequesterAvatar', () => ({
  default: ({ name }: { name: string }) => <span data-testid="requester-avatar">{name}</span>,
}));
vi.mock('@/features/TopicCreatorAvatar', () => ({
  AvatarCornerBadge: ({ children, corner }: { children: ReactNode; corner?: ReactNode }) => (
    <span>
      {children}
      {corner}
    </span>
  ),
  default: ({ corner, userId }: { corner?: ReactNode; userId?: string }) => (
    <div data-testid="creator-avatar" data-user-id={userId}>
      {corner}
    </div>
  ),
  useTopicCreator: (userId?: string) => (userId ? { fullName: 'Member' } : undefined),
}));
vi.mock('@/store/chat', () => {
  const useChatStore = (
    selector: (state: {
      activeThreadId?: string;
      activeTopicId?: string;
      prefetchMessages: typeof prefetchMessagesMock;
    }) => unknown,
  ) => selector({ activeTopicId: activeTopicIdMock.value, prefetchMessages: prefetchMessagesMock });
  useChatStore.getState = () => ({ prefetchMessages: prefetchMessagesMock });
  return { useChatStore };
});
vi.mock('@/store/chat/selectors', () => ({
  operationSelectors: {
    getAgentRuntimeStartTimeByContext: () => () => runningStartTimeMock.value,
    getVisibleAgentRuntimeStartTimeByContext: () => () => runningStartTimeMock.value,
    isAgentRuntimeRunningByContext: () => () => agentRuntimeRunningMock.value,
    isAgentRuntimeVisiblyRunningByContext: () => () => false,
    isTopicUnreadCompleted: () => () => topicUnreadCompletedMock.value,
    isTopicVisiblyRunning: () => () => false,
  },
}));
vi.mock('@/store/electron', () => {
  const state = () => ({ ...electronTabMocks, activeTabId: undefined, tabs: [] });
  const useElectronStore = (selector: (s: ReturnType<typeof state>) => unknown) =>
    selector(state());
  useElectronStore.getState = state;
  return { useElectronStore };
});
vi.mock('../../hooks/useTopicNavigation', () => ({
  useTopicNavigation: () => useTopicNavigationMock(),
}));
vi.mock('./MetaHoverCard', () => ({
  default: () => null,
}));
vi.mock('./metaCardData', async (importOriginal) => {
  const actual = await importOriginal<typeof MetaCardData>();

  return {
    ...actual,
    // Defaults to undefined so TopicItem skips the hover Popover wrapper in tests.
    getTopicMetaCard: () => topicMetaCardMock.value,
  };
});
vi.mock('./Actions', () => ({
  default: ({
    onRename,
    showInlineArchive,
  }: {
    onRename?: () => void;
    showInlineArchive?: boolean;
  }) => (
    <div data-show-inline-archive={String(!!showInlineArchive)} data-testid="topic-actions">
      <button data-testid="menu-rename" type="button" onClick={onRename} />
    </div>
  ),
}));
vi.mock('./useRenameTopic', () => ({ useRenameTopic: () => renameMock }));
vi.mock('./useDropdownMenu', () => ({
  useTopicItemDropdownMenu: useTopicItemDropdownMenuMock,
}));
// The row only decides *whether* to mount the thread list; the list itself has
// its own tests (`ThreadList/*.test.ts`), so stub it to a marker here.
vi.mock('../../TopicListContent/ThreadList', () => ({
  default: ({ topicId }: { topicId: string }) => (
    <div data-testid="thread-list" data-topic-id={topicId} />
  ),
}));

describe('TopicItem active state', () => {
  beforeEach(() => {
    useTopicNavigationMock.mockReturnValue({
      isInAgentSubRoute: false,
      isInTopicContextRoute: false,
      navigateToTopic: vi.fn(),
      routeTopicId: undefined,
    });
  });

  afterEach(() => {
    scopedTopicMock.value = undefined;
    prefetchMessagesMock.mockClear();
    activeTopicIdMock.value = undefined;
    agentRuntimeRunningMock.value = false;
    runningStartTimeMock.value = undefined;
    topicUnreadCompletedMock.value = false;
    topicMetaCardMock.value = undefined;
    useBriefStore.setState({ briefListMap: {} });
    onlyMineMock.value = false;
    currentUserIdMock.value = 'user-1';
    showRunningTimeMock.value = true;
    hasDraftMock.value = false;
    vi.useRealTimers();
  });

  describe('creator avatar', () => {
    beforeEach(() => {
      useTopicNavigationMock.mockReturnValue({
        focusTopicPopup: vi.fn(),
        isInAgentSubRoute: false,
        isInTopicContextRoute: false,
        navigateToTopic: vi.fn(),
        routeTopicId: undefined,
        urlTopicId: undefined,
      });
    });

    it('shows the creator avatar on a shared agent topic', () => {
      render(<TopicItem id="tpc_test" title="Topic" userId="user-1" />);

      expect(screen.getByTestId('creator-avatar')).toHaveAttribute('data-user-id', 'user-1');
    });

    it('hides the creator avatar on my own topic when only my topics are shown', () => {
      onlyMineMock.value = true;

      render(<TopicItem id="tpc_test" title="Topic" userId="user-1" />);

      expect(screen.queryByTestId('creator-avatar')).not.toBeInTheDocument();
    });

    it('keeps the creator avatar on a retained teammate topic when only my topics are shown', () => {
      onlyMineMock.value = true;

      render(<TopicItem id="tpc_test" title="Topic" userId="user-2" />);

      expect(screen.getByTestId('creator-avatar')).toHaveAttribute('data-user-id', 'user-2');
    });
  });

  it('renders the Project row Agent avatar and keeps its link in the Project', () => {
    scopedTopicMock.value = {
      agentId: 'other-agent',
      agentAvatar: '/avatars/other.png',
      agentName: 'Other Agent',
    };
    useTopicNavigationMock.mockReturnValue({
      isInAgentSubRoute: false,
      isInTopicContextRoute: true,
      routeTopicId: 'project-topic',
      urlTopicId: 'project-topic',
      focusTopicPopup: vi.fn(),
      navigateToTopic: vi.fn(),
    });
    render(
      <TopicListScopeContext value={{ projectId: 'project-1' }}>
        <TopicItem id="project-topic" title="Project work" />
      </TopicListScopeContext>,
    );
    expect(screen.getByRole('img', { name: 'Other Agent' })).toHaveAttribute(
      'src',
      '/avatars/other.png',
    );
    expect(screen.getByTestId('nav-item')).toHaveAttribute(
      'data-href',
      '/team/project/project-1/topic/project-topic',
    );
    expect(screen.getByTestId('nav-item')).toHaveAttribute('data-active', 'true');
  });

  it('keeps the current topic highlighted on topic page sub-routes', () => {
    useTopicNavigationMock.mockReturnValue({
      isInAgentSubRoute: true,
      isInTopicContextRoute: true,
      navigateToTopic: vi.fn(),
      routeTopicId: 'tpc_test',
      urlTopicId: 'tpc_test',
    });

    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(screen.getByTestId('nav-item')).toHaveAttribute('data-active', 'true');
  });

  it('does not highlight a stale topic while visiting non-topic agent sub-routes', () => {
    activeTopicIdMock.value = 'tpc_test';
    useTopicNavigationMock.mockReturnValue({
      isInAgentSubRoute: true,
      isInTopicContextRoute: false,
      navigateToTopic: vi.fn(),
      routeTopicId: undefined,
    });

    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(screen.getByTestId('nav-item')).toHaveAttribute('data-active', 'false');
  });

  it('mounts the right-click menu only once the row is reached', () => {
    useTopicItemDropdownMenuMock.mockClear();
    render(<TopicItem id="tpc_test" title="Topic" />);

    // A mounted menu hook re-renders on every navigation, so idle rows must not mount one.
    expect(useTopicItemDropdownMenuMock).not.toHaveBeenCalled();

    fireEvent.pointerEnter(screen.getByTestId('nav-item'));

    expect(useTopicItemDropdownMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tpc_test', title: 'Topic' }),
    );
  });

  it('prefixes the cmd-click href with the active workspace slug', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(screen.getByTestId('nav-item')).toHaveAttribute(
      'data-href',
      '/team/agent/agt_test/tpc_test',
    );
  });

  it('marks a conversation with an open decision until its agent works again', () => {
    useBriefStore.setState({
      briefListMap: {
        unresolved: [
          { id: 'brf_1', topicId: 'tpc_test', type: 'decision' },
        ] as unknown as BriefItem[],
      },
    });
    const icon = TOPIC_STATUS_VISUALS.waitingForHuman.icon.displayName!;
    const marks = () => screen.queryAllByTestId('topic-item-icon').map((node) => node.dataset.icon);

    const { rerender } = render(<TopicItem id="tpc_test" title="Topic" />);
    expect(marks()).toContain(icon);

    rerender(<TopicItem id="tpc_test" status="running" title="Topic" />);
    expect(marks()).not.toContain(icon);
    expect(screen.getByTestId('ring-loading')).toBeInTheDocument();
  });

  it('shows running elapsed time in the nav item extra slot', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 0, 1, 0, 0, 33);
    vi.setSystemTime(now);
    runningStartTimeMock.value = now - 33_000;

    render(<TopicItem id="tpc_test" status="running" title="Topic" />);

    expect(screen.getByText('00:33')).toBeInTheDocument();
  });

  // The timer takes title width; users can turn it off and keep only the ring.
  it('hides the running elapsed time when the user turned it off', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 0, 1, 0, 0, 33);
    vi.setSystemTime(now);
    runningStartTimeMock.value = now - 33_000;
    showRunningTimeMock.value = false;

    render(<TopicItem id="tpc_test" status="running" title="Topic" />);

    expect(screen.getByTestId('ring-loading')).toBeInTheDocument();
    expect(screen.queryByText('00:33')).not.toBeInTheDocument();
  });

  // After a page refresh only the ACTIVE topic is reconnected into the
  // in-memory operation store; every other running row has no local
  // operation and its timer must fall back to the server-list's
  // `runStartedAt` or it renders nothing (the arrow-pointed rows in the bug
  // report's screenshot).
  it('falls back to the server runStartedAt when no local operation exists', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 0, 1, 0, 2, 37);
    vi.setSystemTime(now);
    runningStartTimeMock.value = undefined;

    render(
      <TopicItem
        id="tpc_test"
        runStartedAt={new Date(now - 157_000).toISOString()}
        status="running"
        title="Topic"
      />,
    );

    expect(screen.getByText('02:37')).toBeInTheDocument();
  });

  // ROOT CAUSE:
  //
  // The persisted `running` status is written by the client that starts or
  // follows a run. A run started by the CLI (`lh topic send --new --device`)
  // left the topic `active` with only the server's run marker, so the row
  // showed no spinner until the user opened the topic and this tab attached.
  //
  // Before: only `status === 'running'` (or a local operation) drew the ring.
  // After: an `active` row with a marker and a server-verified run start does too.
  it('shows a run started elsewhere that only carries the server run marker', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 0, 1, 0, 1, 5);
    vi.setSystemTime(now);
    runningStartTimeMock.value = undefined;

    render(
      <TopicItem
        id="tpc_test"
        metadata={{ runningOperation: { assistantMessageId: 'msg', operationId: 'op' } }}
        runStartedAt={new Date(now - 65_000).toISOString()}
        status="active"
        title="Topic"
      />,
    );

    expect(screen.getByTestId('ring-loading')).toBeInTheDocument();
    expect(screen.getByText('01:05')).toBeInTheDocument();
  });

  // Nothing in such a deployment would ever end that run.
  it('does not keep spinning for a run of Go where Go is not deployed', () => {
    const config = vi.spyOn(gatewayMode, 'getGatewayServerConfig');
    const row = (
      <TopicItem
        id="tpc_test"
        status="running"
        title="Topic"
        metadata={{
          runningOperation: {
            assistantMessageId: 'msg',
            engine: 'go-v1',
            operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
          },
        }}
      />
    );
    config.mockReturnValue({ goAgentGatewayUrl: 'https://go.example' } as never);
    const { unmount } = render(row);
    expect(screen.getByTestId('ring-loading')).toBeInTheDocument();
    unmount();

    config.mockReturnValue({} as never);
    render(row);
    expect(screen.queryByTestId('ring-loading')).not.toBeInTheDocument();
    config.mockRestore();
  });

  it('does not trust a run marker the server found no live run behind', () => {
    runningStartTimeMock.value = undefined;

    render(
      <TopicItem
        id="tpc_test"
        metadata={{ runningOperation: { assistantMessageId: 'msg', operationId: 'op' } }}
        runStartedAt={null}
        status="active"
        title="Topic"
      />,
    );

    expect(screen.queryByTestId('ring-loading')).not.toBeInTheDocument();
  });

  it('prefers the local operation start over the server runStartedAt', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 0, 1, 0, 0, 33);
    vi.setSystemTime(now);
    runningStartTimeMock.value = now - 33_000;

    render(
      <TopicItem
        id="tpc_test"
        runStartedAt={new Date(now - 157_000).toISOString()}
        status="running"
        title="Topic"
      />,
    );

    expect(screen.getByText('00:33')).toBeInTheDocument();
  });

  it('preserves the masked running-tail icon state for the active topic', () => {
    activeTopicIdMock.value = 'tpc_test';
    agentRuntimeRunningMock.value = true;
    useTopicNavigationMock.mockReturnValue({
      isInAgentSubRoute: false,
      isInTopicContextRoute: true,
      navigateToTopic: vi.fn(),
      routeTopicId: 'tpc_test',
      urlTopicId: 'tpc_test',
    });

    render(<TopicItem id="tpc_test" status="running" title="Topic" />);

    expect(screen.queryByTestId('ring-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('topic-item-icon')).not.toBeInTheDocument();
  });

  // Same masked tail, now with the server fallback in play: the answer is
  // visibly complete (ring masked) while the operation finishes its terminal
  // bookkeeping, which on the server routinely runs for seconds. `runStartedAt`
  // only knows the persisted `running` status, so it stays set across that
  // whole window — without the ring's own gate the row kept counting next to a
  // finished answer.
  it('hides the running elapsed time during the masked running tail', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 0, 1, 0, 2, 37);
    vi.setSystemTime(now);
    runningStartTimeMock.value = undefined;
    activeTopicIdMock.value = 'tpc_test';
    agentRuntimeRunningMock.value = true;
    useTopicNavigationMock.mockReturnValue({
      isInAgentSubRoute: false,
      isInTopicContextRoute: true,
      navigateToTopic: vi.fn(),
      routeTopicId: 'tpc_test',
      urlTopicId: 'tpc_test',
    });

    render(
      <TopicItem
        id="tpc_test"
        runStartedAt={new Date(now - 157_000).toISOString()}
        status="running"
        title="Topic"
      />,
    );

    expect(screen.queryByTestId('ring-loading')).not.toBeInTheDocument();
    expect(screen.queryByText('02:37')).not.toBeInTheDocument();
  });

  it('hides the inline archive action while the topic is running', () => {
    render(<TopicItem id="tpc_test" status="running" title="Topic" />);

    expect(screen.getByTestId('topic-actions')).toHaveAttribute(
      'data-show-inline-archive',
      'false',
    );
  });

  it('offers the inline archive action once the topic is idle', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(screen.getByTestId('topic-actions')).toHaveAttribute('data-show-inline-archive', 'true');
  });

  it('keeps idle topics iconless', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(screen.queryByTestId('topic-item-icon')).not.toBeInTheDocument();
  });

  it('prefetches messages when a topic is an unread completion', async () => {
    topicUnreadCompletedMock.value = true;

    render(<TopicItem id="tpc_test" title="Topic" />);

    await waitFor(() => {
      expect(prefetchMessagesMock).toHaveBeenCalledWith({
        agentId: 'agt_test',
        scope: 'main',
        topicId: 'tpc_test',
      });
    });
  });

  it('prefetches unread completed messages after the runtime stops', async () => {
    agentRuntimeRunningMock.value = true;
    topicUnreadCompletedMock.value = true;

    const { rerender } = render(<TopicItem id="tpc_test" title="Topic" />);

    expect(prefetchMessagesMock).not.toHaveBeenCalled();

    agentRuntimeRunningMock.value = false;
    rerender(<TopicItem id="tpc_test" title="Topic done" />);

    await waitFor(() => {
      expect(prefetchMessagesMock).toHaveBeenCalledWith({
        agentId: 'agt_test',
        scope: 'main',
        topicId: 'tpc_test',
      });
    });
  });

  it('shows the topic worktree and branch from structured metadata', () => {
    render(
      <TopicItem
        showWorkingDirectory
        id="tpc_test"
        title="Topic"
        metadata={{
          workingDirectory: '/repo-fix',
          workingDirectoryConfig: {
            git: { activeWorktree: '/repo-fix', branch: 'fix', isWorktree: true },
            path: '/repo',
            repoType: 'git',
          },
        }}
      />,
    );

    expect(screen.getByText('repo/repo-fix · fix')).toBeInTheDocument();
  });

  describe('draft hint', () => {
    beforeEach(() => {
      hasDraftMock.value = true;
    });

    it('stacks the draft hint under the leading icon on a two-line row', () => {
      render(
        <TopicItem
          showWorkingDirectory
          id="tpc_test"
          metadata={{ workingDirectory: '/repo' }}
          title="Topic"
        />,
      );

      expect(within(screen.getByTestId('nav-item-leading')).getByText('draft')).toBeInTheDocument();
      expect(within(screen.getByTestId('nav-item-title')).queryByText('draft')).toBeNull();
    });

    it('keeps the draft hint before the title on a single-line row', () => {
      render(<TopicItem id="tpc_test" title="Topic" />);

      expect(within(screen.getByTestId('nav-item-title')).getByText('draft')).toBeInTheDocument();
      expect(within(screen.getByTestId('nav-item-leading')).queryByText('draft')).toBeNull();
    });
  });

  /** @example A project row is not in the chat store, so only its own status says unread. */
  it('shows the unread dot for a project row whose own status is unread', () => {
    scopedTopicMock.value = { agentId: 'other-agent', agentName: 'Other Agent' };

    render(
      <TopicListScopeContext value={{ projectId: 'project-1' }}>
        <TopicItem id="project-topic" status="unread" title="Project work" />
      </TopicListScopeContext>,
    );

    expect(screen.getByTestId('topic-unread-dot')).toBeInTheDocument();
  });

  describe('goal marker', () => {
    it('marks a topic that has a goal', () => {
      render(<TopicItem hasGoal id="tpc_test" title="Topic" />);

      expect(screen.getByLabelText('metaCard.goal')).toBeInTheDocument();
    });

    it('keeps the execution status ahead of the goal marker', () => {
      render(<TopicItem hasGoal id="tpc_test" status="failed" title="Topic" />);

      expect(screen.queryByLabelText('metaCard.goal')).not.toBeInTheDocument();
    });
  });

  describe('webhook marker', () => {
    it('marks a topic a webhook call started', () => {
      render(<TopicItem id="tpc_test" title="Topic" trigger="webhook" />);

      expect(screen.getByLabelText('management.filters.trigger.webhook')).toBeInTheDocument();
    });

    it('leaves a chat topic unmarked', () => {
      render(<TopicItem id="tpc_test" title="Topic" />);

      expect(screen.queryByLabelText('management.filters.trigger.webhook')).not.toBeInTheDocument();
    });
  });
});

// The mobile surface has no working sidebar (the desktop host of a topic's
// threads), so the rows nest under the topic row there — but only under the
// route's topic. Mounting them under an inactive topic opened its thread while
// `activeTopicId` still pointed elsewhere, and fetched threads per topic.
describe('TopicItem mobile thread list', () => {
  const navigateTo = (urlTopicId?: string) => {
    useTopicNavigationMock.mockReturnValue({
      isInAgentSubRoute: false,
      isInTopicContextRoute: false,
      navigateToTopic: vi.fn(),
      routeTopicId: undefined,
      urlTopicId,
    });
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('nests the route topic threads on the mobile surface', () => {
    vi.stubGlobal('__MOBILE__', true);
    navigateTo('tpc_test');

    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(screen.getByTestId('thread-list')).toHaveAttribute('data-topic-id', 'tpc_test');
  });

  it('does not nest an inactive topic threads on the mobile surface', () => {
    vi.stubGlobal('__MOBILE__', true);
    navigateTo('tpc_other');

    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(screen.queryByTestId('thread-list')).not.toBeInTheDocument();
  });

  it('does not nest the thread list on the desktop surface', () => {
    vi.stubGlobal('__MOBILE__', false);
    navigateTo('tpc_test');

    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(screen.queryByTestId('thread-list')).not.toBeInTheDocument();
  });
});

// A lagging UI turns a repeated click into a double click, and a double click
// used to open the topic in a new desktop tab. New tabs now take an explicit
// gesture (Cmd/Ctrl+click, middle click, or the context menu).
describe('TopicItem double click on desktop', () => {
  beforeEach(() => {
    isDesktopMock.value = true;
  });

  afterEach(() => {
    isDesktopMock.value = false;
    electronTabMocks.activateTab.mockClear();
    electronTabMocks.addNewTab.mockClear();
    electronTabMocks.addTab.mockClear();
  });

  it('switches to the topic without opening a new tab', async () => {
    const navigateToTopic = vi.fn();
    useTopicNavigationMock.mockReturnValue({
      focusTopicPopup: vi.fn().mockResolvedValue(false),
      isInAgentSubRoute: false,
      isInTopicContextRoute: false,
      navigateToTopic,
      routeTopicId: undefined,
      urlTopicId: undefined,
    });

    render(<TopicItem id="tpc_test" title="Topic" />);
    const row = screen.getByTestId('nav-item');
    fireEvent.click(row, { detail: 1 });
    fireEvent.click(row, { detail: 2 });
    fireEvent.doubleClick(row, { detail: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(navigateToTopic).toHaveBeenCalledWith('tpc_test');
    expect(electronTabMocks.addTab).not.toHaveBeenCalled();
    expect(electronTabMocks.addNewTab).not.toHaveBeenCalled();
    expect(electronTabMocks.activateTab).not.toHaveBeenCalled();
  });
});

describe('TopicItem inline rename', () => {
  beforeEach(() => {
    renameMock.canRename = true;
    renameMock.autoRename.mockClear();
    renameMock.saveTitle.mockClear();
    useTopicNavigationMock.mockReturnValue({
      focusTopicPopup: vi.fn().mockResolvedValue(false),
      isInAgentSubRoute: false,
      isInTopicContextRoute: false,
      navigateToTopic: vi.fn(),
      routeTopicId: undefined,
      urlTopicId: undefined,
    });
  });

  const startEditing = () => {
    render(<TopicItem id="tpc_test" title="Topic" />);
    fireEvent.doubleClick(screen.getByTestId('nav-item-title'));
    return screen.getByRole('textbox') as HTMLInputElement;
  };

  it('turns the title into a selected input in place on double click', () => {
    const input = startEditing();

    expect(input.value).toBe('Topic');
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Topic'.length]);
    expect(screen.queryByTestId('nav-item')).not.toBeInTheDocument();
  });

  it('saves the trimmed title on Enter and leaves edit mode', () => {
    const input = startEditing();

    fireEvent.change(input, { target: { value: '  Renamed  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(renameMock.saveTitle).toHaveBeenCalledTimes(1);
    expect(renameMock.saveTitle).toHaveBeenCalledWith('Renamed');
    expect(screen.queryByTestId('topic-title-editor')).not.toBeInTheDocument();
  });

  it('saves when the input loses focus', () => {
    const input = startEditing();

    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.blur(input);

    expect(renameMock.saveTitle).toHaveBeenCalledWith('Renamed');
  });

  it('discards the edit on Escape', () => {
    const input = startEditing();

    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(renameMock.saveTitle).not.toHaveBeenCalled();
    expect(screen.getByTestId('nav-item')).toBeInTheDocument();
  });

  it('saves nothing for an empty title', () => {
    const input = startEditing();

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(renameMock.saveTitle).not.toHaveBeenCalled();
  });

  it('saves nothing for an unchanged title', () => {
    const input = startEditing();

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(renameMock.saveTitle).not.toHaveBeenCalled();
  });

  it('generates a title with the auto-rename button instead of saving the typed one', () => {
    const input = startEditing();
    fireEvent.change(input, { target: { value: 'Typed' } });

    fireEvent.click(screen.getByRole('button'));

    expect(renameMock.autoRename).toHaveBeenCalledTimes(1);
    expect(renameMock.saveTitle).not.toHaveBeenCalled();
    expect(screen.queryByTestId('topic-title-editor')).not.toBeInTheDocument();
  });

  it('edits in place from the menu Rename', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);

    fireEvent.click(screen.getByTestId('menu-rename'));

    expect(screen.getByTestId('topic-title-editor')).toBeInTheDocument();
  });

  it('ignores a double click on the trailing actions', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);

    fireEvent.doubleClick(screen.getByTestId('topic-actions'));

    expect(screen.queryByTestId('topic-title-editor')).not.toBeInTheDocument();
  });

  it('does not edit without edit permission', () => {
    renameMock.canRename = false;
    render(<TopicItem id="tpc_test" title="Topic" />);

    fireEvent.doubleClick(screen.getByTestId('nav-item-title'));

    expect(screen.queryByTestId('topic-title-editor')).not.toBeInTheDocument();
  });
});

describe('TopicItem keyboard', () => {
  const navigateToTopic = vi.fn();

  beforeEach(() => {
    renameMock.canRename = true;
    renameMock.saveTitle.mockClear();
    navigateToTopic.mockClear();
    useTopicNavigationMock.mockReturnValue({
      focusTopicPopup: vi.fn().mockResolvedValue(false),
      isInAgentSubRoute: false,
      isInTopicContextRoute: false,
      navigateToTopic,
      routeTopicId: undefined,
      urlTopicId: undefined,
    });
  });

  const focusRow = () => {
    const row = screen.getByTestId('nav-item');
    row.focus();
    return row;
  };

  it('makes the row focusable', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);

    expect(focusRow()).toHaveFocus();
  });

  it('renames on F2 and returns focus to the row on Enter', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);
    fireEvent.keyDown(focusRow(), { key: 'F2' });

    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(renameMock.saveTitle).toHaveBeenCalledWith('Renamed');
    expect(screen.getByTestId('nav-item')).toHaveFocus();
  });

  it('renames on Enter', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);
    fireEvent.keyDown(focusRow(), { key: 'Enter' });

    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(navigateToTopic).not.toHaveBeenCalled();
  });

  it('opens the topic on Space', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);
    fireEvent.keyDown(focusRow(), { key: ' ' });

    expect(navigateToTopic).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('topic-title-editor')).not.toBeInTheDocument();
  });

  it('returns focus to the row after Escape', () => {
    render(<TopicItem id="tpc_test" title="Topic" />);
    fireEvent.keyDown(focusRow(), { key: 'F2' });

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });

    expect(screen.getByTestId('nav-item')).toHaveFocus();
  });

  it('leaves focus where a blur moved it', () => {
    render(
      <>
        <TopicItem id="tpc_test" title="Topic" />
        <input data-testid="elsewhere" />
      </>,
    );
    fireEvent.keyDown(focusRow(), { key: 'F2' });

    // Moving focus blurs the editor, which saves and closes it.
    act(() => screen.getByTestId('elsewhere').focus());

    expect(screen.queryByTestId('topic-title-editor')).not.toBeInTheDocument();
    expect(screen.getByTestId('elsewhere')).toHaveFocus();
  });

  it('does not rename on F2 without edit permission', () => {
    renameMock.canRename = false;
    render(<TopicItem id="tpc_test" title="Topic" />);

    fireEvent.keyDown(focusRow(), { key: 'F2' });

    expect(screen.queryByTestId('topic-title-editor')).not.toBeInTheDocument();
  });

  it('opens the default topic row on Enter', () => {
    render(<TopicItem title="Default" />);

    fireEvent.keyDown(focusRow(), { key: 'Enter' });

    expect(navigateToTopic).toHaveBeenCalledTimes(1);
  });
});

describe('TopicItem Channel run', () => {
  const run: ChannelRunTopicSource = {
    channel: { id: 'chn_1', projectId: null, title: 'Dataset' },
    preview: 'Set up the studio',
    requester: { avatar: null, id: 'u1', name: 'Mina', type: 'user' },
    thread: { id: 'cht_1', title: 'Studio' },
  };
  const guestRun = { ...run, forGuest: true };

  beforeEach(() => {
    renameMock.canRename = true;
    useTopicNavigationMock.mockReturnValue({
      focusTopicPopup: vi.fn(),
      isInAgentSubRoute: false,
      isInTopicContextRoute: false,
      navigateToTopic: vi.fn(),
      routeTopicId: undefined,
      urlTopicId: undefined,
    });
  });

  it.each([
    ['an ordinary topic', undefined],
    ['a Channel run', run],
    ["a guest's Channel run", guestRun],
  ])('drags %s as a topic and links to its own page', (_name, channelRun) => {
    render(<TopicItem channelRun={channelRun} id="tpc_test" title="Topic" />);
    const row = screen.getByTestId('nav-item');
    const setData = vi.fn();

    fireEvent.dragStart(row, { dataTransfer: { setData, setDragImage: vi.fn() } });

    expect(row).toHaveAttribute('draggable', 'true');
    expect(setData).toHaveBeenCalledWith(
      TOPIC_DRAG_MIME,
      JSON.stringify({ topicId: 'tpc_test', topicTitle: 'Topic' }),
    );
    expect(row).toHaveAttribute('data-href', '/team/agent/agt_test/tpc_test');
  });

  it('leads with the requester and a # badge naming the Channel and Thread', () => {
    render(<TopicItem channelRun={run} id="tpc_test" title="Topic" userId="user-1" />);

    const badge = screen.getByTestId('channel-run-badge');
    expect(badge).toHaveAttribute('aria-label', '# Dataset › Studio');
    expect(badge).toHaveTextContent('Mina');
    expect(within(badge).getByTestId('topic-item-icon')).toHaveAttribute('data-icon', 'Hash');
    expect(screen.queryByTestId('creator-avatar')).not.toBeInTheDocument();
  });

  it('shows the running state on the badge', () => {
    render(<TopicItem channelRun={run} id="tpc_test" status="running" title="Topic" />);

    expect(
      within(screen.getByTestId('channel-run-badge')).getByTestId('ring-loading'),
    ).toBeInTheDocument();
  });

  it('leaves the unread mark to the Channel', () => {
    render(<TopicItem channelRun={run} id="tpc_test" status="unread" title="Topic" />);

    expect(
      within(screen.getByTestId('channel-run-badge')).getByTestId('topic-item-icon'),
    ).toHaveAttribute('data-icon', 'Hash');
  });

  it('names a run without a title by its request', () => {
    render(<TopicItem channelRun={run} id="tpc_test" title="" />);

    expect(screen.getByTestId('nav-item-title')).toHaveTextContent('Set up the studio');
  });

  it("renames a Channel run in place, but not a guest's", () => {
    const { unmount } = render(<TopicItem channelRun={run} id="tpc_test" title="Topic" />);
    fireEvent.doubleClick(screen.getByTestId('nav-item'));
    expect(screen.getByRole('textbox')).toHaveValue('Topic');
    unmount();

    render(<TopicItem channelRun={guestRun} id="tpc_test" title="Topic" />);
    fireEvent.doubleClick(screen.getByTestId('nav-item'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('topic-actions')).toHaveAttribute(
      'data-show-inline-archive',
      'false',
    );
  });
});
