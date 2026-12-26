import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { canGoNative } from '@/libs/contextMenu/canGoNative';

import { useAgentDropdownMenu } from './useDropdownMenu';

const mocks = vi.hoisted(() => ({
  canCreate: true,
  canEdit: true,
  canEditResource: false,
  canManageResource: false,
  canManage: false,
  canManageSettings: false,
  myPinnedIds: [] as string[],
  recommendedIds: [] as string[],
  registryLabels: [] as Array<{
    archived?: boolean;
    color?: string | null;
    id: string;
    name: string;
  }>,
  confirmModal: vi.fn(),
  confirmRemoveAgent: vi.fn(),
  copyToClipboard: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  activeWorkspaceId: 'workspace-1' as string | null,
  home: {
    duplicateAgent: vi.fn(),
    pinAgent: vi.fn(),
    pinAgentGroup: vi.fn(),
    pinItemForMe: vi.fn(),
    refreshAgentList: vi.fn(),
    removeAgent: vi.fn(),
    toggleAgentLabel: vi.fn(),
    updateAgentGroup: vi.fn(),
    updateRecommendedAgents: vi.fn(),
    updateAgentMeta: vi.fn(),
  },
  navigate: vi.fn(),
  openAgentInNewWindow: vi.fn(),
  openRenameModal: vi.fn(),
  setSidebarItemVisible: vi.fn(),
}));

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  return {
    ...actual,
    App: Object.assign(actual.App as object, {
      useApp: () => ({
        message: { error: vi.fn(), success: vi.fn() },
      }),
    }),
  };
});

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  confirmModal: mocks.confirmModal,
  copyToClipboard: mocks.copyToClipboard,
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => mocks.activeWorkspaceId,
}));

vi.mock('@/components/RenameModal', () => ({ openRenameModal: mocks.openRenameModal }));

vi.mock('@/features/ResourcePermission/useResourceAccess', () => ({
  useResourceAccess: () => ({
    canEditResource: mocks.canEditResource,
    canManageResource: mocks.canManageResource,
    isAccessResolved: true,
  }),
}));

vi.mock('@/features/VisibilityConfirmContent', () => ({ default: () => null }));

vi.mock('../../useSidebarItemVisibility', () => ({
  useSidebarItemVisibility: () => ({
    isSidebarItemVisible: () => true,
    setSidebarItemVisible: mocks.setSidebarItemVisible,
  }),
}));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => mocks.navigate,
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: (action: 'create_content' | 'edit_own_content' | 'manage_settings') => ({
    allowed:
      action === 'create_content'
        ? mocks.canCreate
        : action === 'manage_settings'
          ? mocks.canManageSettings
          : mocks.canEdit,
    reason: '',
  }),
}));

vi.mock('@/hooks/useResourceManageable', () => ({
  useResourceManageable: () => mocks.canManage,
}));

vi.mock('@/services/agent', () => ({ agentService: {} }));
vi.mock('@/features/AgentDeleteConfirm', () => ({
  confirmRemoveAgent: mocks.confirmRemoveAgent,
}));

vi.mock('@/features/HomeSidebar/Body/Agent/ModalProvider', () => ({
  useOptionalAgentModal: () => null,
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: { openAgentInNewWindow: typeof vi.fn }) => unknown) =>
    selector({ openAgentInNewWindow: mocks.openAgentInNewWindow }),
}));

vi.mock('@/store/home', () => ({
  useHomeStore: (selector: (state: typeof mocks.home) => unknown) => selector(mocks.home),
}));

vi.mock('@/store/home/selectors', () => ({
  agentLabelSelectors: {
    allLabels: () => mocks.registryLabels,
  },
  homeAgentListSelectors: {
    agentGroups: () => [],
    privateAgentGroups: () => [],
    recommendedAgentIds: () => mocks.recommendedIds,
  },
}));

interface UserStateMock {
  userId: string;
  workspaceUserPreference: { sidebarPinnedItemIds: string[] };
}

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: UserStateMock) => unknown) =>
    selector({
      userId: 'member-1',
      workspaceUserPreference: { sidebarPinnedItemIds: mocks.myPinnedIds },
    }),
}));

vi.mock('@/store/user/selectors', () => ({
  userProfileSelectors: { userId: (state: UserStateMock) => state.userId },
  workspaceUserSettingsSelectors: {
    sidebarPinnedItemIds: (state: UserStateMock) =>
      state.workspaceUserPreference.sidebarPinnedItemIds,
    // The member's sidebar was already set up.
    sidebarSetupPreview: () => null,
  },
}));

vi.mock('../../../../hooks', () => ({ useRevealSidebarSection: () => vi.fn() }));

const getMenuKeys = (items: ReturnType<ReturnType<typeof useAgentDropdownMenu>>) =>
  (items ?? []).flatMap((item) =>
    item && typeof item === 'object' && 'key' in item && item.key ? [item.key] : [],
  );

const getMenuLayout = (items: ReturnType<ReturnType<typeof useAgentDropdownMenu>>) =>
  (items ?? []).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    if ('type' in item && item.type === 'divider') return ['divider'];
    if ('key' in item && item.key) return [item.key];
    return [];
  });

const getMenuItem = (
  items: ReturnType<ReturnType<typeof useAgentDropdownMenu>>,
  key: string,
): { onClick: (info: { domEvent: { stopPropagation: () => void } }) => void } => {
  const found = (items ?? []).find(
    (item) => item && typeof item === 'object' && 'key' in item && item.key === key,
  ) as { onClick: (info: { domEvent: { stopPropagation: () => void } }) => void } | undefined;
  if (!found) throw new Error(`Expected ${key} menu item`);
  return found;
};

type PublicAgentMenuOptions = Partial<
  Pick<
    Parameters<typeof useAgentDropdownMenu>[0],
    'id' | 'labels' | 'labelsEnabled' | 'pinned' | 'visibility'
  >
>;

const renderPublicAgentMenu = (
  userId: string,
  {
    id = 'agent-1',
    labels,
    labelsEnabled,
    pinned = false,
    visibility = 'public',
  }: PublicAgentMenuOptions = {},
) =>
  renderHook(() =>
    useAgentDropdownMenu({
      group: undefined,
      id,
      ...(labels === undefined ? {} : { labels }),
      ...(labelsEnabled === undefined ? {} : { labelsEnabled }),
      openCreateGroupModal: vi.fn(),
      pinned,
      title: 'Public Agent',
      userId,
      visibility,
    }),
  );

describe('useAgentDropdownMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activeWorkspaceId = 'workspace-1';
    mocks.canCreate = true;
    mocks.canEdit = true;
    mocks.canEditResource = false;
    mocks.canManageResource = false;
    mocks.canManage = false;
    mocks.canManageSettings = false;
    mocks.myPinnedIds = [];
    mocks.recommendedIds = [];
    mocks.registryLabels = [];
  });

  describe('workspace pins', () => {
    it('offers a personal pin but no recommend entry to a member', async () => {
      const { result } = renderPublicAgentMenu('creator-1');
      const keys = getMenuKeys(result.current());

      expect(keys).toContain('pin');
      expect(keys).not.toContain('recommend');

      await getMenuItem(result.current(), 'pin').onClick({
        domEvent: { stopPropagation: vi.fn() },
      });
      expect(mocks.home.pinItemForMe).toHaveBeenCalledWith(
        { id: 'agent-1', pinned: false, type: 'agent', visibility: 'public' },
        true,
      );
      // A member's pin never touches the shared column.
      expect(mocks.home.pinAgent).not.toHaveBeenCalled();
    });

    it('lets an owner/admin add a public agent to the recommended agents', async () => {
      mocks.canManageSettings = true;
      mocks.recommendedIds = ['other'];

      const { result } = renderPublicAgentMenu('creator-1');
      expect(getMenuKeys(result.current())).toEqual(expect.arrayContaining(['pin', 'recommend']));

      await getMenuItem(result.current(), 'recommend').onClick({
        domEvent: { stopPropagation: vi.fn() },
      });
      expect(mocks.home.updateRecommendedAgents).toHaveBeenCalledWith(['other', 'agent-1']);
      expect(mocks.home.pinAgent).not.toHaveBeenCalled();
      expect(mocks.toastSuccess).toHaveBeenCalledWith('recommendAgentSuccess');
    });

    it('lets an owner/admin remove a recommended agent', async () => {
      mocks.canManageSettings = true;
      mocks.recommendedIds = ['agent-1', 'other'];

      const { result } = renderPublicAgentMenu('creator-1');
      const recommendItem = getMenuItem(result.current(), 'recommend') as unknown as {
        label: string;
      };
      expect(recommendItem.label).toBe('unrecommendAgent');

      await getMenuItem(result.current(), 'recommend').onClick({
        domEvent: { stopPropagation: vi.fn() },
      });
      expect(mocks.home.updateRecommendedAgents).toHaveBeenCalledWith(['other']);
    });

    it('does not pin a legacy team pin for a member whose sidebar is set up', () => {
      const { result } = renderPublicAgentMenu('creator-1', { pinned: true });
      const keys = getMenuKeys(result.current());
      const pinItem = getMenuItem(result.current(), 'pin') as unknown as { label: string };

      expect(keys).toEqual(expect.arrayContaining(['pin', 'hideFromSidebar']));
      expect(pinItem.label).toBe('pin');
    });

    it('lets a member unpin a team pin copied into their own list', async () => {
      mocks.myPinnedIds = ['agent-1'];
      const { result } = renderPublicAgentMenu('creator-1', { pinned: true });
      const pinItem = getMenuItem(result.current(), 'pin') as unknown as { label: string };
      expect(pinItem.label).toBe('pinOff');

      await getMenuItem(result.current(), 'pin').onClick({
        domEvent: { stopPropagation: vi.fn() },
      });
      expect(mocks.home.pinItemForMe).toHaveBeenCalledWith(
        { id: 'agent-1', pinned: true, type: 'agent', visibility: 'public' },
        false,
      );
      expect(mocks.home.pinAgent).not.toHaveBeenCalled();
    });

    it('never offers to recommend a private agent', () => {
      mocks.canManageSettings = true;

      const { result } = renderPublicAgentMenu('member-1', { visibility: 'private' });
      const keys = getMenuKeys(result.current());

      expect(keys).toContain('pin');
      expect(keys).not.toContain('recommend');
    });

    it('reads a personal pin from the member preference', () => {
      mocks.myPinnedIds = ['agent-1'];

      const { result } = renderPublicAgentMenu('creator-1');
      const pinItem = getMenuItem(result.current(), 'pin') as unknown as { label: string };

      expect(pinItem.label).toBe('pinOff');
    });
  });

  it('keeps non-config actions available to a use-only Workspace member', () => {
    const { result } = renderPublicAgentMenu('creator-1');

    expect(getMenuKeys(result.current())).toEqual([
      'pin',
      'hideFromSidebar',
      'openInNewWindow',
      'copyAgentId',
      'duplicate',
      'moveGroup',
    ]);
  });

  it('shows the Labels submenu only where it is enabled (the agents list page)', () => {
    const { result } = renderPublicAgentMenu('creator-1', { labelsEnabled: true });

    expect(getMenuKeys(result.current())).toContain('labels');
  });

  it('renders label submenu items as native-safe checkbox items with a single color dot in the icon slot', async () => {
    mocks.registryLabels = [
      { color: '#3b82f6', id: 'lbl-1', name: 'Branding & 设计' },
      { color: '#f59e0b', id: 'lbl-2', name: 'Benchmark' },
    ];

    const { result } = renderPublicAgentMenu('creator-1', {
      labels: [{ color: '#3b82f6', id: 'lbl-1', name: 'Branding & 设计' }],
      labelsEnabled: true,
    });

    const items = result.current() ?? [];
    expect(canGoNative(items)).toBe(true);

    const labelsSubmenu = items.find(
      (item) => item && typeof item === 'object' && 'key' in item && item.key === 'labels',
    ) as { children?: Array<Record<string, unknown>> } | undefined;
    const assigned = labelsSubmenu?.children?.find((child) => child.key === 'label-lbl-1');
    const unassigned = labelsSubmenu?.children?.find((child) => child.key === 'label-lbl-2');

    // Regression: packing a check slot + dot inside the 14px `.lobe-menu-icon`
    // overflowed into the margin and jammed the dot against the label text.
    // Using `type: 'checkbox'` keeps only the 8px dot in `icon` and lets the
    // menu component place the check indicator on the right, while
    // `closeOnClick: true` prevents ContextMenu from staying open on a stale
    // controlled snapshot (Base UI defaults CheckboxItem `closeOnClick` to false).
    expect(assigned).toMatchObject({
      checked: true,
      closeOnClick: true,
      key: 'label-lbl-1',
      label: 'Branding & 设计',
      type: 'checkbox',
    });
    expect(unassigned).toMatchObject({
      checked: false,
      closeOnClick: true,
      key: 'label-lbl-2',
      label: 'Benchmark',
      type: 'checkbox',
    });
    const dotStyle = (assigned?.icon as { props?: { style?: Record<string, unknown> } })?.props
      ?.style;
    expect(dotStyle).toMatchObject({
      background: '#3b82f6',
      borderRadius: '50%',
      height: 8,
      width: 8,
    });

    await (unassigned?.onCheckedChange as (checked: boolean) => Promise<void>)(true);
    expect(mocks.home.toggleAgentLabel).toHaveBeenCalledWith('agent-1', 'lbl-2', true);

    await (assigned?.onCheckedChange as (checked: boolean) => Promise<void>)(false);
    expect(mocks.home.toggleAgentLabel).toHaveBeenCalledWith('agent-1', 'lbl-1', false);
  });

  it('offers the Labels submenu on an agent the member cannot configure', () => {
    // Labelling is list organization, not configuration: a member with
    // view-only access to a teammate's public agent may still tag it, and the
    // server agrees (role scope only, no per-resource check).
    mocks.canEditResource = false;

    const { result } = renderPublicAgentMenu('creator-1', { labelsEnabled: true });

    expect(getMenuKeys(result.current())).toContain('labels');
  });

  it('hides the Labels submenu from a viewer', () => {
    // The viewer role holds no `agent:update` grant, so the server refuses —
    // this is the line labelling still respects.
    mocks.canEdit = false;

    const { result } = renderPublicAgentMenu('creator-1', { labelsEnabled: true });

    expect(getMenuKeys(result.current())).not.toContain('labels');
  });

  it('keeps write actions hidden from a Workspace viewer', () => {
    mocks.canCreate = false;
    mocks.canEdit = false;

    const { result } = renderPublicAgentMenu('creator-1');

    // A personal pin only writes the viewer's own preference, so it stays.
    expect(getMenuKeys(result.current())).toEqual([
      'pin',
      'hideFromSidebar',
      'openInNewWindow',
      'copyAgentId',
    ]);
  });

  it('copies the Agent ID from the row menu', async () => {
    const { result } = renderPublicAgentMenu('creator-1', { id: 'agt_sidebar' });

    const stopPropagation = vi.fn();
    await getMenuItem(result.current(), 'copyAgentId').onClick({ domEvent: { stopPropagation } });

    expect(stopPropagation).toHaveBeenCalled();
    expect(mocks.copyToClipboard).toHaveBeenCalledWith('agt_sidebar');
    expect(mocks.toastSuccess).toHaveBeenCalledWith('agent.copyIdSuccess');
  });

  it('hides an Agent through the caller sidebar preference', async () => {
    const { result } = renderPublicAgentMenu('member-1');

    const hideItem = (result.current() ?? []).find(
      (item) => item && typeof item === 'object' && item.key === 'hideFromSidebar',
    );
    if (!hideItem || !('onClick' in hideItem) || !hideItem.onClick) {
      throw new Error('Expected hide-from-sidebar menu item');
    }

    await hideItem.onClick({ domEvent: { stopPropagation: vi.fn() } } as never);

    expect(mocks.setSidebarItemVisible).toHaveBeenCalledWith('agent-1', false);
  });

  it('tells the user to wait when delete is refused by a pending history migration', async () => {
    // Regression: a 409 TRANSFER_IN_PROGRESS used to fall through to the
    // generic "operation failed, please try again", which invited immediate
    // retries that could never succeed until the backfill drained.
    mocks.canEditResource = true;
    mocks.canManage = true;
    mocks.home.removeAgent.mockRejectedValueOnce(
      Object.assign(new Error('migrating'), {
        data: { code: 'CONFLICT', errorData: { code: 'TRANSFER_IN_PROGRESS' }, httpStatus: 409 },
      }),
    );

    const { result } = renderPublicAgentMenu('member-1');

    const deleteItem = (result.current() ?? []).find(
      (item) => item && typeof item === 'object' && 'key' in item && item.key === 'delete',
    ) as { onClick: (info: { domEvent: { stopPropagation: () => void } }) => void } | undefined;
    if (!deleteItem) throw new Error('Expected delete menu item');

    deleteItem.onClick({ domEvent: { stopPropagation: vi.fn() } });
    const { agentId, onConfirm } = mocks.confirmRemoveAgent.mock.calls[0][0] as {
      agentId: string;
      onConfirm: (options: { acknowledgeForeignContent: boolean }) => Promise<void>;
    };
    expect(agentId).toBe('agent-1');
    await onConfirm({ acknowledgeForeignContent: true });

    expect(mocks.home.removeAgent).toHaveBeenCalledWith('agent-1', {
      acknowledgeForeignContent: true,
    });
    expect(mocks.toastError).toHaveBeenCalledWith('deleteHistoryMigrating');
  });

  const findDeleteItem = (items: unknown[]) =>
    items.find(
      (item) => item && typeof item === 'object' && 'key' in item && item.key === 'delete',
    );

  it("offers delete to a workspace Admin on another member's shared agent", () => {
    // Admin: not the creator and not the Owner (client `canManage` false), but
    // the server's `canManage` (AGENT_UPDATE:all) is true.
    mocks.canEditResource = true;
    mocks.canManage = false;
    mocks.canManageResource = true;

    const { result } = renderPublicAgentMenu('member-1');

    expect(findDeleteItem(result.current() ?? [])).toBeDefined();
  });

  it("hides delete from a member on another member's agent", () => {
    mocks.canEditResource = true;
    mocks.canManage = false;
    mocks.canManageResource = false;

    const { result } = renderPublicAgentMenu('member-1');

    expect(findDeleteItem(result.current() ?? [])).toBeUndefined();
  });

  it('stays native-eligible (string labels only, including the Move to Category submenu)', () => {
    mocks.canEditResource = true;

    const { result } = renderPublicAgentMenu('member-1');

    expect(canGoNative(result.current() ?? [])).toBe(true);
  });

  it('groups display, organization, access, and destructive actions by intent', () => {
    mocks.canEditResource = true;
    mocks.canManage = true;
    mocks.canManageResource = true;

    const { result } = renderPublicAgentMenu('member-1');

    expect(getMenuLayout(result.current())).toEqual([
      'pin',
      'hideFromSidebar',
      'openInNewWindow',
      'copyAgentId',
      'divider',
      'rename',
      'duplicate',
      'moveGroup',
      'divider',
      'permission',
      'divider',
      'delete',
    ]);
  });

  it('keeps Lobe AI (the inbox) organizable but never deletable or duplicable', () => {
    mocks.canEditResource = true;
    mocks.canManage = true;
    mocks.canManageResource = true;

    const { result } = renderHook(() =>
      useAgentDropdownMenu({
        group: undefined,
        id: 'inbox-agent',
        openCreateGroupModal: vi.fn(),
        pinned: false,
        slug: 'inbox',
        title: 'Lobe AI',
        userId: 'member-1',
        visibility: 'public',
      }),
    );

    const keys = getMenuKeys(result.current());
    expect(keys).toEqual(expect.arrayContaining(['pin', 'hideFromSidebar', 'rename', 'moveGroup']));
    expect(keys).not.toContain('delete');
    expect(keys).not.toContain('duplicate');
    expect(keys).not.toContain('permission');
    expect(keys).not.toContain('visibility');
  });

  it('hides the Permission shortcut from a non-author member who can configure the agent', () => {
    mocks.canEditResource = true;

    const { result } = renderPublicAgentMenu('member-1');

    expect(getMenuKeys(result.current())).not.toContain('permission');
  });

  it('offers the Permission shortcut to the creator or a workspace owner', () => {
    mocks.canEditResource = true;
    mocks.canManageResource = true;

    const { result } = renderPublicAgentMenu('member-1');

    const permissionItem = (result.current() ?? []).find(
      (item) => item && typeof item === 'object' && 'key' in item && item.key === 'permission',
    ) as { onClick: (info: { domEvent: { stopPropagation: () => void } }) => void } | undefined;

    expect(permissionItem).toBeTruthy();
    expect((permissionItem as unknown as { label: string }).label).toBe(
      'permission.page.agentEntry',
    );

    permissionItem?.onClick({ domEvent: { stopPropagation: vi.fn() } });

    expect(mocks.navigate).toHaveBeenCalledWith('/agent/agent-1/permission');
  });

  it('hides the Permission shortcut in personal mode — there are no members to scope', () => {
    mocks.activeWorkspaceId = null;
    mocks.canEditResource = true;

    const { result } = renderHook(() =>
      useAgentDropdownMenu({
        group: undefined,
        id: 'agent-1',
        openCreateGroupModal: vi.fn(),
        pinned: false,
        title: 'Personal Agent',
        userId: 'member-1',
        visibility: 'private',
      }),
    );

    expect(getMenuKeys(result.current())).not.toContain('permission');
  });
  it('renames through the shared modal, writing the field the row label came from', async () => {
    mocks.canEditResource = true;

    const { result } = renderHook(() =>
      useAgentDropdownMenu({
        group: undefined,
        id: 'agent-1',
        name: 'Claude Code',
        openCreateGroupModal: vi.fn(),
        pinned: false,
        title: 'Claude Code',
        userId: 'member-1',
        visibility: 'public',
      }),
    );

    getMenuItem(result.current(), 'rename').onClick({ domEvent: { stopPropagation: vi.fn() } });

    expect(mocks.openRenameModal).toHaveBeenCalledOnce();
    const { defaultValue, onSave } = mocks.openRenameModal.mock.calls[0][0] as {
      defaultValue: string;
      onSave: (next: string) => Promise<void>;
    };
    expect(defaultValue).toBe('Claude Code');

    await onSave('Claude Code 2');

    // The row shows `name`, so that is what a rename writes — never the role.
    expect(mocks.home.updateAgentMeta).toHaveBeenCalledWith('agent-1', { name: 'Claude Code 2' });
  });

  it('renames the role only when there is no name to show', async () => {
    mocks.canEditResource = true;

    const { result } = renderHook(() =>
      useAgentDropdownMenu({
        group: undefined,
        id: 'agent-1',
        name: null,
        openCreateGroupModal: vi.fn(),
        pinned: false,
        title: 'Health Assistant',
        userId: 'member-1',
        visibility: 'public',
      }),
    );

    getMenuItem(result.current(), 'rename').onClick({ domEvent: { stopPropagation: vi.fn() } });

    const { onSave } = mocks.openRenameModal.mock.calls[0][0] as {
      onSave: (next: string) => Promise<void>;
    };
    await onSave('Care Assistant');

    expect(mocks.home.updateAgentMeta).toHaveBeenCalledWith('agent-1', {
      title: 'Care Assistant',
    });
  });
});
