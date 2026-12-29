/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canGoNative } from '@/libs/contextMenu/canGoNative';
import { toNativeTemplate } from '@/libs/contextMenu/toNativeTemplate';

import { TopicListScopeContext } from '../../TopicListScope';
import { buildTopicPrompt } from './buildTopicPrompt';
import { useTopicItemDropdownMenu } from './useDropdownMenu';

const favoriteMenuItemMock = vi.hoisted(() =>
  vi.fn((target?: unknown) => (target ? { key: 'toggleFavorite', label: 'favorite.add' } : null)),
);
vi.mock('@/features/Favorites', () => ({ useFavoriteMenuItem: favoriteMenuItemMock }));

const locationFixture = vi.hoisted(() => ({ pathname: '/project/project-1/topic/topic-1' }));
const removeMock = vi.hoisted(() => vi.fn());
const confirmDeleteMock = vi.hoisted(() => vi.fn());
vi.mock('@/features/DeleteTopicConfirm', () => ({ confirmRemoveTopic: confirmDeleteMock }));
vi.mock('@/hooks/useActiveLocation', () => ({ useActiveLocation: () => locationFixture }));

const scopeFixture = vi.hoisted(() => ({
  enabled: false,
  favorite: false,
  providerType: null as string | null,
}));
const refreshProjectMock = vi.hoisted(() => vi.fn());
const navigateMock = vi.hoisted(() => vi.fn());
const autoRenameMock = vi.hoisted(() => vi.fn());
const refreshProjectTopicsMock = vi.hoisted(() => vi.fn());
vi.mock('@/store/projectWorkingDirectory', () => ({
  useProjectDirectoryStore: {
    getState: () => ({ refreshProjectTopics: refreshProjectTopicsMock }),
  },
}));
const favoriteMock = vi.hoisted(() => vi.fn());
const completeMock = vi.hoisted(() => vi.fn());
const cloneMock = vi.hoisted(() => vi.fn());
vi.mock('../../useScopedTopics', () => ({
  useScopedTopic: () =>
    scopeFixture.enabled
      ? {
          agentHeterogeneousProviderType: scopeFixture.providerType,
          agentId: 'agent-other',
          favorite: scopeFixture.favorite,
          id: 'topic-1',
        }
      : undefined,
  useScopedTopics: () => ({
    scope: scopeFixture.enabled ? { projectId: 'project-1' } : null,
    refresh: refreshProjectMock,
  }),
}));
vi.mock('@/services/topic', () => ({ topicService: { cloneTopic: cloneMock } }));

const openTopicShareMock = vi.hoisted(() => vi.fn());
vi.mock('@/features/SharePopover/useOpenTopicShare', () => ({
  useOpenTopicShare: () => openTopicShareMock,
}));
const changeRecentTopicMock = vi.hoisted(() =>
  vi.fn((_id: string, _change: unknown, run: () => Promise<unknown>) => run()),
);
const refreshRecentsMock = vi.hoisted(() => vi.fn());
vi.mock('@/store/home', () => {
  const state = { changeRecentTopic: changeRecentTopicMock, refreshRecents: refreshRecentsMock };
  return {
    useHomeStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});

const permissionMock = vi.hoisted(() => ({
  create_content: true,
  edit_own_content: true,
}));
const versionMock = vi.hoisted(() => ({ isDesktop: false }));
const workspaceMock = vi.hoisted(() => ({
  id: null as string | null,
  slug: null as string | null,
}));

vi.mock('antd', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  App: {
    useApp: () => ({
      message: {
        success: vi.fn(),
      },
      modal: {
        confirm: vi.fn(),
      },
    }),
  },
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => workspaceMock.id,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => workspaceMock.slug,
}));

const labState = vi.hoisted(() => ({ enableTopicBugReport: false, showHarnessSettings: false }));
const harnessFixture = vi.hoisted(() => ({ bound: false }));
const bugReportTargetMock = vi.hoisted(() => vi.fn());
vi.mock('@/business/client/hooks/useTopicBugReportMenuItem', () => ({
  useTopicBugReportMenuItem: (target: unknown) => {
    bugReportTargetMock(target);
    return { key: 'reportProblem', label: 'actions.reportProblem' };
  },
}));
vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: typeof labState) => unknown) => selector(labState),
}));
vi.mock('@/store/user/selectors', () => ({
  labPreferSelectors: {
    enableTopicBugReport: (state: typeof labState) => state.enableTopicBugReport,
    showHarnessSettings: (state: typeof labState) => state.showHarnessSettings,
  },
}));

vi.mock('@/components/RenameModal', () => ({
  openRenameModal: vi.fn(),
}));

vi.mock('@/const/version', () => ({
  get isDesktop() {
    return versionMock.isDesktop;
  },
}));

vi.mock('@/features/Electron/titlebar/RecentlyViewed/plugins', () => ({
  pluginRegistry: {
    parseUrl: vi.fn(),
  },
}));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => navigateMock,
}));

vi.mock('@/hooks/useAppOrigin', () => ({
  useAppOrigin: () => 'https://example.com',
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: (action: 'create_content' | 'edit_own_content') => ({
    allowed: permissionMock[action],
    reason: '',
  }),
}));

const agentMapFixture = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ activeAgentId: 'agent-1', agentMap: agentMapFixture.value }),
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      autoRenameTopicTitle: autoRenameMock,
      duplicateTopic: vi.fn(),
      favoriteTopic: favoriteMock,
      markTopicCompleted: completeMock,
      removeTopic: removeMock,
      topicDataMap: {},
      topicDetailMap: {
        'topic-1': { metadata: { harness: harnessFixture.bound ? 'go-v1' : undefined } },
      },
      unmarkTopicCompleted: completeMock,
      updateTopicTitle: vi.fn(),
    }),
}));

vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ addTab: vi.fn() }),
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ openGroupTopicInNewWindow: vi.fn(), openTopicInNewWindow: vi.fn() }),
}));

const getMenuItem = (
  items: NonNullable<ReturnType<ReturnType<typeof useTopicItemDropdownMenu>['dropdownMenu']>>,
  key: string,
) => items.find((item) => item && 'key' in item && item.key === key);

const getCopySubmenuItem = (
  items: NonNullable<ReturnType<ReturnType<typeof useTopicItemDropdownMenu>['dropdownMenu']>>,
  key: string,
) => {
  const copyMenu = getMenuItem(items, 'copy');
  if (!copyMenu || !('children' in copyMenu) || !copyMenu.children) return undefined;
  return copyMenu.children.find((item) => item && 'key' in item && item.key === key);
};

describe('useTopicItemDropdownMenu', () => {
  beforeEach(() => {
    scopeFixture.enabled = false;
    scopeFixture.favorite = false;
    scopeFixture.providerType = null;
    vi.clearAllMocks();
    permissionMock.create_content = true;
    permissionMock.edit_own_content = true;
    versionMock.isDesktop = false;
    workspaceMock.id = null;
    workspaceMock.slug = null;
    labState.enableTopicBugReport = false;
    labState.showHarnessSettings = false;
    harnessFixture.bound = false;
    agentMapFixture.value = {};
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, 'execCommand');
  });

  it.each([
    ['copySessionId', 'topic-1'],
    ['copyLink', 'https://example.com/agent/agent-1/topic-1'],
    ['copyTopicPrompt', buildTopicPrompt({ id: 'topic-1', title: 'Topic 1' })],
  ])('copies %s when the Clipboard API is unavailable', async (key, expected) => {
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue(undefined as never);
    let copiedText: string | undefined;
    const copy = vi.fn(() => {
      copiedText = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: copy });
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
    );
    const item = getCopySubmenuItem(result.current.dropdownMenu(), key);
    if (!item || !('onClick' in item)) throw new Error('Expected copy action');

    await item.onClick?.({} as never);

    expect(copy).toHaveBeenCalledWith('copy');
    expect(copiedText).toBe(expected);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('scopes the copied topic prompt to the active workspace', async () => {
    workspaceMock.id = 'ws_1';
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as never);
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
    );
    const item = getCopySubmenuItem(result.current.dropdownMenu(), 'copyTopicPrompt');
    if (!item || !('onClick' in item)) throw new Error('Expected copy action');

    await item.onClick?.({} as never);

    expect(writeText).toHaveBeenCalledWith(
      buildTopicPrompt({ id: 'topic-1', title: 'Topic 1', workspaceId: 'ws_1' }),
    );
    expect(writeText.mock.calls[0][0]).toContain('lh topic view topic-1 -L 500 --workspace ws_1');
  });

  it.each([
    ['/team/project/project-1/topic/topic-1', true],
    ['/project/project-1/topic/topic-other', false],
    ['/project/project-1/settings', false],
  ])(
    'after deleting a Project row at %s, navigates home only for the current Topic',
    async (pathname, shouldNavigate) => {
      scopeFixture.enabled = true;
      locationFixture.pathname = pathname;
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic' }),
      );
      const item = getMenuItem(result.current.dropdownMenu(), 'delete');
      if (!item || !('onClick' in item)) throw new Error('Missing delete');
      item.onClick?.({} as never);
      await confirmDeleteMock.mock.calls[0][0].onConfirm(false);
      expect(removeMock).toHaveBeenCalledWith('topic-1', false);
      expect(refreshProjectMock).toHaveBeenCalledOnce();
      if (shouldNavigate) expect(navigateMock).toHaveBeenCalledWith('/project/project-1');
      else expect(navigateMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['/project/project-1/topic/topic-1', true],
    ['/project/project-1/topic/topic-other', false],
  ])(
    'after archiving a Project row at %s, navigates home only for the current Topic',
    async (pathname, shouldNavigate) => {
      scopeFixture.enabled = true;
      locationFixture.pathname = pathname;
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic' }),
      );

      await result.current.toggleCompleted();

      expect(completeMock).toHaveBeenCalledWith('topic-1');
      expect(refreshProjectMock).toHaveBeenCalledOnce();
      if (shouldNavigate) expect(navigateMock).toHaveBeenCalledWith('/project/project-1');
      else expect(navigateMock).not.toHaveBeenCalled();
    },
  );

  it('stays on the Topic the user opened while the archive was in flight', async () => {
    scopeFixture.enabled = true;
    locationFixture.pathname = '/project/project-1/topic/topic-1';
    let finishArchive!: () => void;
    completeMock.mockReturnValueOnce(new Promise<void>((resolve) => (finishArchive = resolve)));
    const { rerender, result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic' }),
    );

    const archiving = result.current.toggleCompleted();
    locationFixture.pathname = '/project/project-1/topic/topic-other';
    rerender();
    finishArchive();
    await archiving;

    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('does not navigate once the user left the Project while the archive was in flight', async () => {
    scopeFixture.enabled = true;
    locationFixture.pathname = '/project/project-1/topic/topic-1';
    let finishArchive!: () => void;
    completeMock.mockReturnValueOnce(new Promise<void>((resolve) => (finishArchive = resolve)));
    const { result, unmount } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic' }),
    );

    const archiving = result.current.toggleCompleted();
    unmount();
    finishArchive();
    await archiving;

    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('copies the row Agent link even when another Agent is active', async () => {
    scopeFixture.enabled = true;
    const writeText = vi.fn();
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard);
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Other agent topic' }),
    );
    const item = getCopySubmenuItem(result.current.dropdownMenu(), 'copyLink');
    if (!item || !('onClick' in item)) throw new Error('Missing copy link');
    await item.onClick?.({} as never);
    expect(writeText).toHaveBeenCalledWith('https://example.com/agent/agent-other/topic-1');
  });

  it('keeps the active workspace prefix in the copied link', async () => {
    workspaceMock.slug = 'lobehub';
    const writeText = vi.fn();
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard);
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
    );
    const item = getCopySubmenuItem(result.current.dropdownMenu(), 'copyLink');
    if (!item || !('onClick' in item)) throw new Error('Missing copy link');
    await item.onClick?.({} as never);
    expect(writeText).toHaveBeenCalledWith('https://example.com/lobehub/agent/agent-1/topic-1');
  });

  it.each(['favorite', 'markCompleted'])(
    'refreshes the Project list immediately after %s',
    async (key) => {
      scopeFixture.enabled = true;
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic' }),
      );
      const item = getMenuItem(result.current.dropdownMenu(), key);
      if (!item || !('onClick' in item)) throw new Error('Missing mutation');
      await item.onClick?.({} as never);
      expect(refreshProjectMock).toHaveBeenCalledOnce();
    },
  );

  it('auto-renames using messages from the row Agent', async () => {
    scopeFixture.enabled = true;
    // Auto-rename shares the inline editor's path, which refreshes every
    // project projection through the store rather than the scoped SWR hook.
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        TopicListScopeContext.Provider,
        { value: { projectId: 'project-1' } as never },
        children,
      );
    const { result } = renderHook(
      () => useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic' }),
      { wrapper },
    );
    const item = getMenuItem(result.current.dropdownMenu(), 'autoRename');
    if (!item || !('onClick' in item)) throw new Error('Missing auto rename');
    await item.onClick?.({} as never);
    expect(autoRenameMock).toHaveBeenCalledWith('topic-1', 'agent-other');
    expect(refreshProjectTopicsMock).toHaveBeenCalledWith('project-1');
  });

  it('duplicates a Project topic without requiring an Agent sidebar cache', async () => {
    scopeFixture.enabled = true;
    cloneMock.mockResolvedValue('topic-copy');
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic' }),
    );
    const item = getMenuItem(result.current.dropdownMenu(), 'duplicate');
    if (!item || !('onClick' in item)) throw new Error('Missing duplicate');
    await item.onClick?.({} as never);
    expect(cloneMock).toHaveBeenCalled();
    expect(refreshProjectMock).toHaveBeenCalledOnce();
    expect(navigateMock).toHaveBeenCalledWith('/project/project-1/topic/topic-copy');
  });

  it('keeps project association out of the individual topic menu', () => {
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic' }),
    );
    expect(getMenuItem(result.current.dropdownMenu(), 'associate-project')).toBeUndefined();
  });

  it('groups desktop topic actions by intent', () => {
    versionMock.isDesktop = true;

    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
    );
    const items = result.current.dropdownMenu();

    expect(items.map((item) => (item && 'key' in item ? item.key : 'divider'))).toEqual([
      'markCompleted',
      'favorite',
      'toggleFavorite',
      'divider',
      'autoRename',
      'rename',
      'divider',
      'share',
      'copy',
      'duplicate',
      'forwardToAgent',
      'moveToAgent',
      'divider',
      'openInNewTab',
      'openOnRight',
      'openInNewWindow',
      'divider',
      'delete',
    ]);
    const copyMenu = getMenuItem(items, 'copy');
    expect(copyMenu).toMatchObject({ label: 'copy' });
    expect(
      copyMenu && 'children' in copyMenu && copyMenu.children
        ? copyMenu.children.map((child) => (child && 'key' in child ? child.key : 'divider'))
        : [],
    ).toEqual(['copySessionId', 'copyLink', 'copyTopicPrompt']);
    expect(getMenuItem(items, 'share')).toMatchObject({ label: 'share' });
  });

  it('offers the irreversible topic upgrade where the engine settings show', () => {
    const { result, rerender } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', placement: 'header', title: 'Topic 1' }),
    );
    const item = () => getMenuItem(result.current.dropdownMenu(), 'newHarness');
    expect(item()).toBeUndefined();
    labState.showHarnessSettings = true;
    rerender();
    expect(item()).toMatchObject({ disabled: false, label: 'actions.useNewHarness' });
    agentMapFixture.value = {
      'agent-1': { agencyConfig: { heterogeneousProvider: { type: 'codex' } } },
    };
    rerender();
    expect(item()).toBeUndefined();
    labState.showHarnessSettings = false;
    agentMapFixture.value = { 'agent-1': { chatConfig: { newTopicHarness: 'go-v1' } } };
    rerender();
    expect(item()).toMatchObject({ disabled: false, label: 'actions.useNewHarness' });
    permissionMock.edit_own_content = false;
    rerender();
    expect(item()).toMatchObject({ disabled: true });
    permissionMock.edit_own_content = true;
    harnessFixture.bound = true;
    rerender();
    expect(item()).toMatchObject({ disabled: true, label: 'actions.usingNewHarness' });
    agentMapFixture.value = {};
    rerender();
    expect(item()).toMatchObject({ disabled: true, label: 'actions.usingNewHarness' });
  });

  it('puts Report Bug next to the message chain check when the lab is on', () => {
    labState.enableTopicBugReport = true;

    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', placement: 'header', title: 'Topic 1' }),
    );
    const keys = result.current
      .dropdownMenu()
      .map((item) => (item && 'key' in item ? item.key : 'divider'));

    expect(keys.slice(-5)).toEqual(['divider', 'diagnose', 'reportProblem', 'divider', 'delete']);
    expect(bugReportTargetMock).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent-1', topicId: 'topic-1' }),
    );
  });

  it('leaves the message chain check to the open conversation, except on mobile', () => {
    const check = () => {
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
      );
      return getMenuItem(result.current.dropdownMenu(), 'diagnose');
    };

    expect(check()).toBeUndefined();
    // The mobile header has no topic menu to hold it.
    vi.stubGlobal('__MOBILE__', true);
    expect(check()).toBeDefined();
  });

  it('shows a pinned project topic as pinned in the conversation header', () => {
    scopeFixture.enabled = true;
    scopeFixture.favorite = true;
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', placement: 'header', title: 'Topic 1' }),
    );

    expect(getMenuItem(result.current.dropdownMenu(), 'favorite')).toMatchObject({
      label: 'actions.unpin',
    });
  });

  it.each([
    ['delete', 'remove'],
    ['markCompleted', 'remove'],
    ['favorite', { favorite: true }],
  ])('keeps Recent in step with %s', async (key, change) => {
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
    );
    const item = getMenuItem(result.current.dropdownMenu(), key);
    if (!item || !('onClick' in item)) throw new Error('Missing action');
    await item.onClick?.({} as never);
    if (key === 'delete') await confirmDeleteMock.mock.calls[0][0].onConfirm(false);

    expect(changeRecentTopicMock).toHaveBeenCalledWith('topic-1', change, expect.any(Function));
  });

  it('disables topic management actions for workspace viewers', () => {
    permissionMock.create_content = false;
    permissionMock.edit_own_content = false;

    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
    );
    const items = result.current.dropdownMenu();

    for (const key of [
      'markCompleted',
      'favorite',
      'autoRename',
      'rename',
      'duplicate',
      'moveToAgent',
      'share',
      'delete',
    ]) {
      expect(getMenuItem(items, key)).toMatchObject({ disabled: true });
    }

    expect(getMenuItem(items, 'copy')).not.toMatchObject({ disabled: true });
    expect(getCopySubmenuItem(items, 'copySessionId')).not.toMatchObject({ disabled: true });
    expect(getCopySubmenuItem(items, 'copyLink')).not.toMatchObject({ disabled: true });
    expect(getCopySubmenuItem(items, 'copyTopicPrompt')).not.toMatchObject({ disabled: true });
  });

  it('keeps the copy submenu eligible for the native desktop context menu', () => {
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
    );
    const items = result.current.dropdownMenu();

    expect(canGoNative(items)).toBe(true);
    const { template } = toNativeTemplate(items);
    const copyEntry = template.find((entry) => entry.type === 'submenu');
    expect(copyEntry).toMatchObject({
      label: 'copy',
      sfSymbol: 'doc.on.doc',
      submenu: [
        { label: 'actions.copyMenu.topicId', sfSymbol: 'number', type: 'normal' },
        { label: 'actions.copyMenu.link', sfSymbol: 'link', type: 'normal' },
        { label: 'actions.copyMenu.topicPrompt', sfSymbol: 'text.bubble', type: 'normal' },
      ],
      type: 'submenu',
    });
  });

  it('keeps copy actions flat with full labels on mobile surfaces', () => {
    vi.stubGlobal('__MOBILE__', true);
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
    );
    const items = result.current.dropdownMenu();

    expect(getMenuItem(items, 'copy')).toBeUndefined();
    expect(getMenuItem(items, 'copySessionId')).toMatchObject({ label: 'actions.copySessionId' });
    expect(getMenuItem(items, 'copyLink')).toMatchObject({ label: 'actions.copyLink' });
    expect(getMenuItem(items, 'copyTopicPrompt')).toMatchObject({
      label: 'actions.copyTopicPrompt',
    });
  });

  describe('inline archive', () => {
    const heterogeneousAgent = {
      agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
    };

    it('is offered for heterogeneous agent topics and archives on toggle', async () => {
      agentMapFixture.value = { 'agent-1': heterogeneousAgent };
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
      );

      expect(result.current.canInlineArchive).toBe(true);
      expect(result.current.isCompleted).toBe(false);
      await result.current.toggleCompleted();

      expect(completeMock).toHaveBeenCalledWith('topic-1');
    });

    it('resolves the row Agent rather than the active one', () => {
      scopeFixture.enabled = true;
      agentMapFixture.value = { 'agent-other': heterogeneousAgent };
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
      );

      expect(result.current.canInlineArchive).toBe(true);
    });

    it('is offered for a project row whose agent config was never loaded', () => {
      scopeFixture.enabled = true;
      scopeFixture.providerType = 'claude-code';
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
      );

      expect(result.current.canInlineArchive).toBe(true);
    });

    it('is not offered for regular agents', () => {
      agentMapFixture.value = { 'agent-1': { agencyConfig: {} } };
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
      );

      expect(result.current.canInlineArchive).toBe(false);
    });

    it('is not offered to viewers without edit permission', () => {
      agentMapFixture.value = { 'agent-1': heterogeneousAgent };
      permissionMock.edit_own_content = false;
      const { result } = renderHook(() =>
        useTopicItemDropdownMenu({ id: 'topic-1', title: 'Topic 1' }),
      );

      expect(result.current.canInlineArchive).toBe(false);
    });
  });

  it('offers Favorites beside Pin, linking the row topic under its agent', () => {
    const { result } = renderHook(() =>
      useTopicItemDropdownMenu({ fav: true, id: 'topic-1', title: 'Topic 1' }),
    );

    const keys = result.current
      .dropdownMenu()
      .map((item) => (item && 'key' in item ? item.key : 'divider'));
    expect(keys.slice(keys.indexOf('favorite'), keys.indexOf('favorite') + 2)).toEqual([
      'favorite',
      'toggleFavorite',
    ]);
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

  it('holds the favorite add until a placeholder topic title is replaced', () => {
    renderHook(() => useTopicItemDropdownMenu({ id: 'topic-1', title: '...' }));

    expect(favoriteMenuItemMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ snapshotReady: false }),
      { showHotkey: false },
    );
  });
});
