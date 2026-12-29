/**
 * @vitest-environment happy-dom
 */
import type { RecentItem } from '@lobechat/types';
import type { DropdownItem } from '@lobehub/ui';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTopicItemDropdownMenu } from '@/features/AgentSidebar/Topic/List/Item/useDropdownMenu';
import { useRecentTopicMenu } from '@/features/Home/Recents/useDropdownMenu';

import { useTopicActions } from './useTopicActions';

const env = vi.hoisted(() => ({ guest: false, isDesktop: false, pathname: '/' }));
const mocks = vi.hoisted(() => ({
  changeRecentTopic: vi.fn((_id: string, _change: unknown, run: () => Promise<unknown>) => run()),
  cloneTopic: vi.fn(async () => 'topic-copy'),
  favoriteTopic: vi.fn(async () => {}),
  markTopicCompleted: vi.fn(async () => {}),
  navigate: vi.fn(),
  openGroupTopicInNewWindow: vi.fn(),
  openShare: vi.fn(),
  refreshRecents: vi.fn(async () => {}),
  refreshTopicDetail: vi.fn(async () => {}),
  removeTopic: vi.fn(async () => {}),
  toastError: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { init: () => {}, type: '3rdParty' },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: {
    error: mocks.toastError,
    loading: () => ({ close: () => {} }),
    success: vi.fn(),
  },
}));
vi.mock('@/const/version', () => ({
  get isDesktop() {
    return env.isDesktop;
  },
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => null,
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => null,
}));
vi.mock('@/business/client/hooks/useDocumentTransferMenuItem', () => ({
  useDocumentTransferMenuItem: () => undefined,
}));
vi.mock('@/business/client/hooks/useTopicBugReportMenuItem', () => ({
  useTopicBugReportMenuItem: () => null,
}));
vi.mock('@/features/ChannelRunTopics/useGuestRun', () => ({
  useGuestRun: () => (env.guest ? { forGuest: true } : undefined),
}));
vi.mock('@/features/AgentSidebar/Topic/useScopedTopics', () => ({
  useScopedTopic: () => undefined,
  useScopedTopics: () => ({ refresh: vi.fn(), scope: null }),
}));
vi.mock('@/features/Favorites', () => ({
  useFavoriteMenuItem: () => ({ key: 'toggleFavorite', label: 'favorite.add' }),
}));
vi.mock('@/features/PrivateAgentLinkNotice', () => ({
  usePrivateAgentLinkNotice: () => async () => false,
}));
vi.mock('@/features/SharePopover/useOpenTopicShare', () => ({
  useOpenTopicShare: () => mocks.openShare,
}));
vi.mock('@/features/DeleteTopicConfirm', () => ({
  confirmRemoveTopic: ({ onConfirm }: { onConfirm: (removeFiles: boolean) => unknown }) =>
    onConfirm(false),
}));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => mocks.navigate,
}));
vi.mock('@/hooks/useActiveLocation', () => ({
  useActiveLocation: () => ({ pathname: env.pathname }),
}));
vi.mock('@/hooks/useAppOrigin', () => ({ useAppOrigin: () => 'https://example.com' }));
vi.mock('@/hooks/useHarnessSettings', () => ({ useHarnessSettings: () => false }));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/services/topic', () => ({ topicService: { cloneTopic: mocks.cloneTopic } }));
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ activeAgentId: 'agent-1', agentMap: {} }),
}));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      favoriteTopic: mocks.favoriteTopic,
      markTopicCompleted: mocks.markTopicCompleted,
      refreshTopicDetail: mocks.refreshTopicDetail,
      removeTopic: mocks.removeTopic,
      topicDataMap: {},
      topicDetailMap: {},
    }),
}));
vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ addTab: vi.fn() }),
}));
vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      openGroupTopicInNewWindow: mocks.openGroupTopicInNewWindow,
      openTopicInNewWindow: vi.fn(),
    }),
}));
vi.mock('@/store/home', () => {
  const state = {
    changeRecentTopic: mocks.changeRecentTopic,
    refreshRecents: mocks.refreshRecents,
  };
  return {
    useHomeStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});
vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: object) => unknown) => selector({}),
}));
vi.mock('@/store/user/selectors', () => ({
  labPreferSelectors: { enableTopicBugReport: () => false },
}));

const SHARED = [
  'markCompleted',
  'favorite',
  'toggleFavorite',
  'autoRename',
  'rename',
  'share',
  'copy',
  'duplicate',
  'forwardToAgent',
  'moveToAgent',
];

const recent: RecentItem = {
  agentId: 'agent-1',
  icon: '',
  id: 'topic-1',
  routePath: '/topic/topic-1',
  status: null,
  title: 'Topic 1',
  type: 'topic',
  updatedAt: new Date(0),
};
const groupRecent: RecentItem = {
  ...recent,
  agentId: null,
  routePath: '/group/group-1/topic-1',
};

type ActionItem = { key: string; label?: unknown; onClick?: () => unknown };
const actionsOf = (items: DropdownItem[]) =>
  items.filter((item) => !!item && 'key' in item && !!item.key) as unknown as ActionItem[];
const keysOf = (items: DropdownItem[]) => actionsOf(items).map((item) => item.key);

const recentMenu = (item = recent) => renderHook(() => useRecentTopicMenu(item)).result.current();
const topicMenu = (placement: 'header' | 'list') =>
  renderHook(() =>
    useTopicItemDropdownMenu({ id: 'topic-1', placement, title: 'Topic 1' }),
  ).result.current.dropdownMenu();

const click = async (items: DropdownItem[], key: string) => {
  const item = actionsOf(items).find((entry) => entry.key === key);
  if (!item?.onClick) throw new Error(`Missing ${key}`);
  await act(async () => {
    await item.onClick!();
  });
};

describe('topic menu', () => {
  beforeEach(() => {
    env.guest = false;
    env.isDesktop = false;
    env.pathname = '/';
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([false, true])(
    'lists the same items in the same order in every place (desktop: %s)',
    (isDesktop) => {
      env.isDesktop = isDesktop;
      const window = isDesktop ? ['openInNewWindow'] : [];
      const tab = isDesktop ? ['openInNewTab'] : [];

      const recents = recentMenu();
      const list = topicMenu('list');
      const header = topicMenu('header');

      expect(keysOf(recents)).toEqual([...SHARED, ...tab, ...window, 'delete']);
      expect(keysOf(list)).toEqual([...SHARED, ...tab, 'openOnRight', ...window, 'delete']);
      expect(keysOf(header)).toEqual([...SHARED, ...window, 'diagnose', 'delete']);

      const labels = (items: DropdownItem[]) =>
        actionsOf(items)
          .filter(({ key }) => SHARED.includes(key))
          .map(({ label }) => label);
      expect(labels(list)).toEqual(labels(recents));
      expect(labels(header)).toEqual(labels(recents));
    },
  );

  it('never leads, ends or doubles a divider', () => {
    for (const items of [recentMenu(), topicMenu('list'), recentMenu(groupRecent)]) {
      const divider = items.map((item) => !!item && 'type' in item && item.type === 'divider');
      expect(divider[0]).toBe(false);
      expect(divider.at(-1)).toBe(false);
      expect(divider.some((value, index) => value && divider[index + 1])).toBe(false);
    }
  });

  it("only copies from a guest's Channel run", () => {
    env.guest = true;

    expect(keysOf(recentMenu())).toEqual(['copy']);
    expect(keysOf(topicMenu('header'))).toEqual(['copy']);
  });

  it('leaves out what needs an agent for a group chat topic', async () => {
    env.isDesktop = true;
    const items = recentMenu(groupRecent);

    expect(keysOf(items)).toEqual([
      'markCompleted',
      'toggleFavorite',
      'autoRename',
      'rename',
      'copy',
      'duplicate',
      'openInNewTab',
      'openInNewWindow',
      'delete',
    ]);
    await click(items, 'openInNewWindow');
    expect(mocks.openGroupTopicInNewWindow).toHaveBeenCalledWith('group-1', 'topic-1');
  });

  describe('from Recent', () => {
    it.each([
      ['markCompleted', 'remove', mocks.markTopicCompleted],
      ['delete', 'remove', mocks.removeTopic],
      ['favorite', { favorite: true }, mocks.favoriteTopic],
    ] as const)('changes the row and the topic with %s', async (key, change, write) => {
      await click(recentMenu(), key);

      expect(mocks.changeRecentTopic).toHaveBeenCalledWith('topic-1', change, expect.any(Function));
      expect(write).toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it.each(['markCompleted', 'delete'])(
      'returns Home before %s takes the open conversation away',
      async (key) => {
        env.pathname = '/acme/topic/topic-1';
        await click(recentMenu(), key);
        expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/');

        mocks.navigate.mockClear();
        env.pathname = '/topic/topic-2';
        await click(recentMenu(), key);
        expect(mocks.navigate).not.toHaveBeenCalled();
      },
    );

    it('reads the open conversation back after it moved to another agent', () => {
      const moved = () =>
        renderHook(() =>
          useTopicActions({ id: 'topic-1', isCompleted: false, title: 'Topic 1' }),
        ).result.current.onMoved();

      moved();
      expect(mocks.refreshTopicDetail).not.toHaveBeenCalled();

      env.pathname = '/topic/topic-1';
      moved();
      expect(mocks.refreshTopicDetail).toHaveBeenCalledExactlyOnceWith('topic-1');
      expect(mocks.refreshRecents).toHaveBeenCalledTimes(2);
    });

    it('unpins a pinned row', async () => {
      await click(recentMenu({ ...recent, favorite: true }), 'favorite');

      expect(mocks.favoriteTopic).toHaveBeenCalledWith('topic-1', false);
    });

    it('opens the copy, although no topic list is loaded there', async () => {
      await click(recentMenu(), 'duplicate');

      expect(mocks.cloneTopic).toHaveBeenCalled();
      expect(mocks.refreshRecents).toHaveBeenCalled();
      expect(mocks.navigate).toHaveBeenCalledWith('/topic/topic-copy');
    });

    it('says so when the archive fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.markTopicCompleted.mockRejectedValueOnce(new Error('offline'));

      await click(recentMenu(), 'markCompleted');

      expect(mocks.toastError).toHaveBeenCalledWith('operationFailed');
    });
  });
});
