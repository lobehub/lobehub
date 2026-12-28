/**
 * @vitest-environment happy-dom
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useMenu } from './useMenu';

const favoriteMenuItemMock = vi.hoisted(() =>
  vi.fn((target?: unknown) => (target ? { key: 'toggleFavorite', label: 'favorite.add' } : null)),
);
vi.mock('@/features/Favorites', () => ({ useFavoriteMenuItem: favoriteMenuItemMock }));

const messageSuccessMock = vi.hoisted(() => vi.fn());
const modalConfirmMock = vi.hoisted(() => vi.fn());
const openTopicInNewWindowMock = vi.hoisted(() => vi.fn());
const toggleWideScreenMock = vi.hoisted(() => vi.fn());
const favoriteTopicMock = vi.hoisted(() => vi.fn());
const autoRenameTopicTitleMock = vi.hoisted(() => vi.fn());
const removeTopicMock = vi.hoisted(() => vi.fn());
const updateTopicTitleMock = vi.hoisted(() => vi.fn());
const useLocationMock = vi.hoisted(() => vi.fn());
const channelRunMock = vi.hoisted(() => ({ value: undefined as { forGuest: true } | undefined }));
const labState = vi.hoisted(() => ({ enableTopicBugReport: false }));
const bugReportTargetMock = vi.hoisted(() => vi.fn());
const workingDirectoryMock = vi.hoisted(() => ({ value: '/tmp/workdir' as string | undefined }));

vi.mock('@/business/client/hooks/useAuthorInfo', () => ({
  useAuthorInfo: () => ({ fullName: 'Miao Miao' }),
}));

vi.mock('@/business/client/hooks/useTopicBugReportMenuItem', () => ({
  useTopicBugReportMenuItem: (target: unknown) => {
    bugReportTargetMock(target);
    return { key: 'reportProblem', label: 'topic:actions.reportProblem' };
  },
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: typeof labState) => unknown) => selector(labState),
}));

vi.mock('@/store/user/selectors', () => ({
  labPreferSelectors: {
    enableTopicBugReport: (state: typeof labState) => state.enableTopicBugReport,
  },
}));

vi.mock('@/components/RenameModal', () => ({
  openRenameModal: vi.fn(),
}));

vi.mock('@/const/version', () => ({
  isDesktop: true,
}));

vi.mock('@/features/Conversation/useAgentContext', () => ({
  useAgentContext: () => ({ agentId: 'agent-1', topicId: 'topic-1' }),
}));

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<{ App: Record<string, unknown> } & Record<string, unknown>>();

  return {
    ...actual,
    App: {
      ...actual.App,
      useApp: () => ({
        message: { success: messageSuccessMock },
        modal: { confirm: modalConfirmMock },
      }),
    },
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { ns?: string }) => `${options?.ns ? `${options.ns}:` : ''}${key}`,
  }),
}));

vi.mock('react-router', () => ({
  useLocation: useLocationMock,
  useParams: () => ({}),
}));

vi.mock('@/store/chat/selectors', () => ({
  topicSelectors: {
    getTopicById: (id: string) => (state: { topics: Record<string, unknown> }) => state.topics[id],
    getTopicWorkingDirectory: () => (state: Record<string, unknown>) => state.workingDirectory,
  },
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      activeAgentId: 'agent-1',
      activeTopicId: 'topic-other-pane',
      topics: {
        'topic-1': {
          channelRun: channelRunMock.value,
          favorite: false,
          id: 'topic-1',
          title: 'Topic 1',
          updatedAt: '2026-05-27T00:15:00.000Z',
          userId: 'user-1',
        },
        'topic-other-pane': {
          id: 'topic-other-pane',
          title: 'Other pane topic',
        },
      },
      autoRenameTopicTitle: autoRenameTopicTitleMock,
      favoriteTopic: favoriteTopicMock,
      removeTopic: removeTopicMock,
      updateTopicTitle: updateTopicTitleMock,
      workingDirectory: workingDirectoryMock.value,
    }),
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      openTopicInNewWindow: openTopicInNewWindowMock,
      toggleWideScreen: toggleWideScreenMock,
    }),
}));

vi.mock('@/store/global/selectors', () => ({
  systemStatusSelectors: {
    wideScreen: () => false,
  },
}));

const isActionItem = (
  item: unknown,
): item is {
  children?: unknown[];
  desc?: unknown;
  key: string;
  label?: unknown;
  onClick?: () => void;
} => !!item && typeof item === 'object' && 'key' in item;

const findCopySubmenuItem = (items: unknown[], key: string) => {
  const copyMenu = items.find((item) => isActionItem(item) && item.key === 'copy');
  if (!isActionItem(copyMenu) || !copyMenu.children) return undefined;
  return copyMenu.children.find((item) => isActionItem(item) && item.key === key);
};

describe('Conversation header action menu', () => {
  afterEach(() => {
    channelRunMock.value = undefined;
    labState.enableTopicBugReport = false;
    workingDirectoryMock.value = '/tmp/workdir';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, 'execCommand');
  });

  it('copies the displayed topic ID without the Clipboard API', async () => {
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-1' });
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue(undefined as never);
    let copiedText: string | undefined;
    const copy = vi.fn(() => {
      copiedText = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: copy });
    const { result } = renderHook(() => useMenu());
    const item = findCopySubmenuItem(result.current.menuItems(), 'copySessionId');
    if (!isActionItem(item)) throw new Error('Expected copy action');

    await item.onClick?.();

    expect(copy).toHaveBeenCalledWith('copy');
    expect(copiedText).toBe('topic-1');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it("offers nothing that would change or delete a guest's Channel run", () => {
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-1' });
    const changes = () => {
      const { result } = renderHook(() => useMenu({ share: { onClick: vi.fn() } }));
      return result.current
        .menuItems()
        .flatMap((item) => (isActionItem(item) ? [item.key] : []))
        .filter((key) => ['autoRename', 'delete', 'favorite', 'rename', 'share'].includes(key));
    };

    expect(changes()).toHaveLength(5);
    channelRunMock.value = { forGuest: true };
    expect(changes()).toEqual([]);
  });

  it('groups topic ID and working directory under a Copy submenu when both exist, and stays flat otherwise', () => {
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-1' });

    const { result } = renderHook(() => useMenu());
    const desktopItems = result.current.menuItems();
    const copyMenu = desktopItems.find((item) => isActionItem(item) && item.key === 'copy');
    expect(copyMenu).toMatchObject({ key: 'copy', label: 'common:copy' });
    expect(isActionItem(copyMenu) ? copyMenu.children : []).toMatchObject([
      { key: 'copySessionId', label: 'topic:actions.copyMenu.topicId' },
      { key: 'copyWorkingDirectory', label: 'topic:actions.copyMenu.workingDirectory' },
    ]);

    workingDirectoryMock.value = undefined;
    const { result: singleCopyResult } = renderHook(() => useMenu());
    const singleItems = singleCopyResult.current.menuItems();
    expect(singleItems.find((item) => isActionItem(item) && item.key === 'copy')).toBeUndefined();
    expect(
      singleItems.find((item) => isActionItem(item) && item.key === 'copySessionId'),
    ).toMatchObject({ label: 'topic:actions.copySessionId' });

    workingDirectoryMock.value = '/tmp/workdir';
    vi.stubGlobal('__MOBILE__', true);
    const { result: mobileResult } = renderHook(() => useMenu());
    const mobileItems = mobileResult.current.menuItems();
    expect(mobileItems.find((item) => isActionItem(item) && item.key === 'copy')).toBeUndefined();
    expect(
      mobileItems.find((item) => isActionItem(item) && item.key === 'copySessionId'),
    ).toMatchObject({ label: 'topic:actions.copySessionId' });
    expect(
      mobileItems.find((item) => isActionItem(item) && item.key === 'copyWorkingDirectory'),
    ).toMatchObject({ label: 'topic:actions.copyWorkingDirectory' });
  });
  it('reuses the sidebar open-in-new-window action for the active topic', () => {
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-1' });

    const { result } = renderHook(() => useMenu());

    const popupItem = result.current
      .menuItems()
      .find((item) => isActionItem(item) && item.key === 'openInNewWindow');

    expect(popupItem).toBeDefined();
    if (!isActionItem(popupItem)) {
      throw new Error('Expected popup menu item to be a clickable action item');
    }
    expect(popupItem?.label).toBe('topic:actions.openInNewWindow');

    act(() => {
      popupItem?.onClick?.();
    });

    expect(openTopicInNewWindowMock).toHaveBeenCalledWith('agent-1', 'topic-1');
  });

  it('does not include the popup-window action inside popup routes', () => {
    useLocationMock.mockReturnValue({ pathname: '/popup/agent/agent-1/topic-1' });

    const { result } = renderHook(() => useMenu());

    const popupItem = result.current
      .menuItems()
      .find((item) => isActionItem(item) && item.key === 'openInNewWindow');

    expect(popupItem).toBeUndefined();
  });

  it('renders topic info in the dropdown header above menu actions', () => {
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-1' });

    const { result } = renderHook(() => useMenu());

    const topicInfoItem = result.current
      .menuItems()
      .find((item) => isActionItem(item) && item.key === 'topic-info');

    expect(topicInfoItem).toBeUndefined();
    expect(result.current.menuHeader).toBeDefined();

    render(result.current.menuHeader);

    expect(screen.getByText('topic:info.title')).toBeInTheDocument();
    expect(screen.getByText(/Miao Miao.*topic:info.updatedAt/)).toBeInTheDocument();
  });

  it('offers the problem report only when its lab is on', () => {
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-1' });
    const findReportItem = (items: unknown[]) =>
      items.find((item) => isActionItem(item) && item.key === 'reportProblem');

    const { rerender, result } = renderHook(() => useMenu());
    expect(findReportItem(result.current.menuItems())).toBeUndefined();

    labState.enableTopicBugReport = true;
    rerender();

    expect(findReportItem(result.current.menuItems())).toBeDefined();
    expect(bugReportTargetMock).toHaveBeenLastCalledWith({
      agentId: 'agent-1',
      threadId: undefined,
      topicId: 'topic-1',
    });
  });

  it('leads the topic-actions group with Share only when the caller provides it', () => {
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-1' });
    const onShare = vi.fn();
    const keysOf = (items: unknown[]) =>
      items.map((item) => (isActionItem(item) ? item.key : undefined)).filter(Boolean);

    const { result: personal } = renderHook(() => useMenu());
    expect(keysOf(personal.current.menuItems())).not.toContain('share');

    const { result } = renderHook(() => useMenu({ share: { disabled: true, onClick: onShare } }));
    const items = result.current.menuItems();
    const keys = keysOf(items);
    expect(keys.slice(keys.indexOf('share'), keys.indexOf('share') + 3)).toEqual([
      'share',
      'openInNewWindow',
      'copy',
    ]);

    const shareItem = items.find((item) => isActionItem(item) && item.key === 'share');
    expect(shareItem).toMatchObject({ disabled: true, label: 'common:share' });
    if (!isActionItem(shareItem)) throw new Error('Expected share action');
    shareItem.onClick?.();
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('offers Favorites for the open topic beside Pin, without the hotkey', () => {
    const { result } = renderHook(() => useMenu());

    const keys = result.current
      .menuItems()
      .map((item) => (item && 'key' in item ? item.key : undefined));
    expect(keys.slice(0, 2)).toEqual(['favorite', 'toggleFavorite']);
    expect(favoriteMenuItemMock).toHaveBeenLastCalledWith(
      {
        path: '/agent/agent-1/topic-1',
        snapshotReady: true,
        targetId: 'topic-1',
        title: 'Topic 1',
        type: 'topic',
      },
      { showHotkey: false },
    );
  });
});
