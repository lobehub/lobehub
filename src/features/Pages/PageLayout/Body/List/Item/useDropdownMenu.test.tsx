/**
 * @vitest-environment happy-dom
 */
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDropdownMenu } from './useDropdownMenu';

const permissionMock = vi.hoisted(() => ({
  create_content: true,
  edit_own_content: true,
}));

const CURRENT_USER_ID = vi.hoisted(() => 'user-1');

const useDocumentTransferMenuItemMock = vi.hoisted(() => vi.fn(() => []));

const favoriteMenuItemFor = vi.hoisted(
  () => (target: unknown, _options?: unknown) =>
    target ? { key: 'toggleFavorite', label: 'favorite.add', onClick: () => {} } : null,
);

const useFavoriteMenuItemMock = vi.hoisted(() => vi.fn(favoriteMenuItemFor));

const uiMock = vi.hoisted(() => ({ copyToClipboard: vi.fn(), toastSuccess: vi.fn() }));

const storeMock = vi.hoisted(() => ({
  activeWorkspaceSlug: undefined as string | undefined,
  activeWorkspaceId: undefined as string | undefined,
  document: undefined as
    | {
        id: string;
        metadata?: { emoji?: string };
        title?: string;
        userId?: string;
        visibility?: 'private' | 'public' | null;
      }
    | undefined,
}));

vi.mock('@/features/Favorites', () => ({
  useFavoriteMenuItem: useFavoriteMenuItemMock,
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  copyToClipboard: uiMock.copyToClipboard,
  toast: { error: vi.fn(), success: uiMock.toastSuccess },
}));

vi.mock('@/hooks/useAppOrigin', () => ({
  useAppOrigin: () => 'https://app.example.com',
}));

vi.mock('antd', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  App: {
    useApp: () => ({
      message: {
        error: vi.fn(),
        success: vi.fn(),
      },
      modal: {
        confirm: vi.fn(),
      },
    }),
  },
}));

vi.mock('@/const/version', () => ({
  isDesktop: false,
}));

vi.mock('@/features/Electron/titlebar/RecentlyViewed/plugins', () => ({
  pluginRegistry: {
    parseUrl: vi.fn(),
  },
}));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: (action: 'create_content' | 'edit_own_content') => ({
    allowed: permissionMock[action],
    reason: '',
  }),
}));

vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ addTab: vi.fn() }),
}));

vi.mock('@/store/page', () => ({
  pageSelectors: {
    getDocumentById: (_id: string) => (_s: unknown) => storeMock.document,
    getFilteredDocuments: (_s: unknown) => (storeMock.document ? [storeMock.document] : []),
  },
  pageActions: {
    duplicatePage: vi.fn(),
    publishPageToWorkspace: vi.fn(),
    removePage: vi.fn(),
    setPageVisibility: vi.fn(),
  },
  usePageStore: (selector: (state: Record<string, unknown>) => unknown) => selector({}),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ user: { id: CURRENT_USER_ID } }),
}));

vi.mock('@/store/user/selectors', () => ({
  userProfileSelectors: {
    userId: (state: { user?: { id?: string } }) => state.user?.id,
  },
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => storeMock.activeWorkspaceId,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => storeMock.activeWorkspaceSlug,
}));

vi.mock('@/business/client/hooks/useDocumentTransferMenuItem', () => ({
  useDocumentTransferMenuItem: useDocumentTransferMenuItemMock,
}));

const getMenuItem = (
  items: NonNullable<ReturnType<ReturnType<typeof useDropdownMenu>>>,
  key: string,
) => items.find((item) => item && 'key' in item && item.key === key);

const clickMenuItem = (
  item: ReturnType<typeof getMenuItem>,
  domEvent: { stopPropagation: ReturnType<typeof vi.fn> },
) => {
  expect(item).toBeDefined();
  expect(item && 'onClick' in item && typeof item.onClick === 'function').toBe(true);
  if (item && 'onClick' in item && typeof item.onClick === 'function') {
    (item.onClick as unknown as (info: { domEvent: typeof domEvent }) => void)({ domEvent });
  }
};

describe('Page list item dropdown menu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permissionMock.create_content = true;
    permissionMock.edit_own_content = true;
    storeMock.activeWorkspaceId = undefined;
    storeMock.activeWorkspaceSlug = undefined;
    storeMock.document = undefined;
    useFavoriteMenuItemMock.mockImplementation(favoriteMenuItemFor);
  });

  it('labels the page transfer action as Move', () => {
    renderHook(() => useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }));

    expect(useDocumentTransferMenuItemMock).toHaveBeenCalledWith('page-1', {
      transferLabel: 'pageEditor.menu.move',
    });
  });

  it('stops a menu click from reaching the row that opened it', () => {
    // A page row is a link. If the menu click keeps bubbling the row navigates,
    // which unmounts the inline rename field before it can be typed into.
    const toggleEditing = vi.fn();
    const { result } = renderHook(() => useDropdownMenu({ pageId: 'page-1', toggleEditing }));
    const rename = getMenuItem(result.current(), 'rename');

    const domEvent = { stopPropagation: vi.fn() };
    clickMenuItem(rename, domEvent);

    expect(domEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(toggleEditing).toHaveBeenCalledWith(true);
  });

  it('keeps the row click from firing for destructive menu actions too', () => {
    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );

    for (const key of ['duplicate', 'delete']) {
      const domEvent = { stopPropagation: vi.fn() };
      const item = getMenuItem(result.current(), key);

      clickMenuItem(item, domEvent);

      expect(domEvent.stopPropagation).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the row click from firing for injected transfer actions', () => {
    // Business builds hand these entries over with a plain `onClick`; they run
    // through the same wrapper so "Move" cannot navigate the row either.
    const transfer = vi.fn();
    useDocumentTransferMenuItemMock.mockReturnValueOnce([
      { key: 'move', label: 'Move', onClick: transfer },
    ] as never);

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );
    const move = getMenuItem(result.current(), 'move');
    const domEvent = { stopPropagation: vi.fn() };

    clickMenuItem(move, domEvent);

    expect(domEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(transfer).toHaveBeenCalledTimes(1);
  });

  it.each([
    [undefined, 'https://app.example.com/resource/page/abc'],
    ['acme', 'https://app.example.com/acme/resource/page/abc'],
  ])('copies the page link in the %s workspace', async (slug, url) => {
    // Viewers can copy it too: the link grants nothing by itself.
    permissionMock.create_content = false;
    permissionMock.edit_own_content = false;
    storeMock.activeWorkspaceSlug = slug;

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'docs_abc', toggleEditing: vi.fn() }),
    );
    const item = getMenuItem(result.current(), 'copyLink');
    const domEvent = { stopPropagation: vi.fn() };

    expect(item).not.toMatchObject({ disabled: true });
    clickMenuItem(item, domEvent);

    expect(domEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(uiMock.copyToClipboard).toHaveBeenCalledWith(url);
    await waitFor(() => expect(uiMock.toastSuccess).toHaveBeenCalledWith('pageEditor.linkCopied'));
  });

  it('has no copy link entry for a page that is still being created', () => {
    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'temp-page-1', toggleEditing: vi.fn() }),
    );

    expect(getMenuItem(result.current(), 'copyLink')).toBeUndefined();
  });

  it('disables page management actions for workspace viewers', () => {
    permissionMock.create_content = false;
    permissionMock.edit_own_content = false;

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );
    const items = result.current();

    expect(getMenuItem(items, 'rename')).toMatchObject({ disabled: true });
    expect(getMenuItem(items, 'duplicate')).toMatchObject({ disabled: true });
    expect(getMenuItem(items, 'delete')).toMatchObject({ disabled: true });
  });

  it("lets a workspace editor delete another member's page", () => {
    storeMock.activeWorkspaceId = 'ws-1';
    storeMock.document = { id: 'page-1', userId: 'another-member', visibility: 'public' };

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );

    expect(getMenuItem(result.current(), 'delete')).toMatchObject({ disabled: false });
  });

  it('exposes "publish to workspace" for private pages in workspace mode', () => {
    storeMock.activeWorkspaceId = 'ws-1';
    storeMock.document = { id: 'page-1', userId: CURRENT_USER_ID, visibility: 'private' };

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );
    const items = result.current();

    expect(getMenuItem(items, 'publishToWorkspace')).toBeTruthy();
  });

  it('hides "publish to workspace" for workspace-visible pages', () => {
    storeMock.activeWorkspaceId = 'ws-1';
    storeMock.document = { id: 'page-1', userId: CURRENT_USER_ID, visibility: 'public' };

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );
    const items = result.current();

    expect(getMenuItem(items, 'publishToWorkspace')).toBeUndefined();
  });

  it('hides "publish to workspace" in personal mode even for private pages', () => {
    storeMock.activeWorkspaceId = undefined;
    storeMock.document = { id: 'page-1', visibility: 'private' };

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );
    const items = result.current();

    expect(getMenuItem(items, 'publishToWorkspace')).toBeUndefined();
  });

  it('hides "publish to workspace" for viewers without edit permission', () => {
    storeMock.activeWorkspaceId = 'ws-1';
    storeMock.document = { id: 'page-1', userId: CURRENT_USER_ID, visibility: 'private' };
    permissionMock.edit_own_content = false;

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );
    const items = result.current();

    expect(getMenuItem(items, 'publishToWorkspace')).toBeUndefined();
  });

  it('offers the same page favorite as the open page menu', () => {
    storeMock.document = { id: 'page-1', metadata: { emoji: '📄' }, title: 'Roadmap' };

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );

    expect(useFavoriteMenuItemMock).toHaveBeenLastCalledWith(
      {
        icon: '📄',
        path: '/page/page-1',
        targetId: 'page-1',
        title: 'Roadmap',
        type: 'page',
      },
      { showHotkey: false },
    );
    expect(getMenuItem(result.current(), 'toggleFavorite')).toBeTruthy();
  });

  it('falls back to the untitled placeholder for a page without a title', () => {
    storeMock.document = { id: 'page-1' };

    renderHook(() => useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }));

    expect(useFavoriteMenuItemMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ icon: null, title: 'pageEditor.titlePlaceholder' }),
      { showHotkey: false },
    );
  });

  it('keeps the row click from firing when toggling the favorite', () => {
    storeMock.document = { id: 'page-1', title: 'Roadmap' };
    const toggle = vi.fn();
    useFavoriteMenuItemMock.mockImplementation((target) =>
      target ? { key: 'toggleFavorite', label: 'favorite.add', onClick: toggle } : null,
    );

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );
    const favorite = getMenuItem(result.current(), 'toggleFavorite');
    const domEvent = { stopPropagation: vi.fn() };

    clickMenuItem(favorite, domEvent);

    expect(domEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('has no favorite entry until the page is loaded', () => {
    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'page-1', toggleEditing: vi.fn() }),
    );

    expect(getMenuItem(result.current(), 'toggleFavorite')).toBeUndefined();
  });

  it('has no favorite entry for a page that is still being created', () => {
    // An optimistic row's client-minted id is swapped for the server id once
    // creation lands; a favorite saved against it would point at no page.
    storeMock.document = { id: 'temp-page-1', title: 'Draft' };

    const { result } = renderHook(() =>
      useDropdownMenu({ pageId: 'temp-page-1', toggleEditing: vi.fn() }),
    );

    expect(useFavoriteMenuItemMock).toHaveBeenLastCalledWith(undefined, { showHotkey: false });
    expect(getMenuItem(result.current(), 'toggleFavorite')).toBeUndefined();
  });
});
