/**
 * @vitest-environment happy-dom
 */
import { INBOX_SESSION_ID } from '@lobechat/const';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { INSTALLED_PLUGINS_KEY } from '@/store/tool/slices/plugin/projection';

import { useMcpActionButton } from './useMcpActionButton';

const mocks = vi.hoisted(() => ({
  activeWorkspaceSlug: null as string | null,
  detailContext: {
    haveCloudEndpoint: false,
    identifier: 'context7',
    name: 'Context7',
  } as { haveCloudEndpoint?: boolean; identifier?: string; name?: string },
  installMCPPlugin: vi.fn(),
  installed: false,
  isAuthLoading: false,
  isAuthenticated: true,
  isInstalledPluginsConfirmed: true,
  isLogin: true as boolean | undefined,
  navigate: vi.fn(),
  permissions: {
    create_content: { allowed: true, reason: undefined as string | undefined },
    edit_own_content: { allowed: true, reason: undefined as string | undefined },
  },
  searchParams: new URLSearchParams(),
  setSearchParams: vi.fn(),
  signIn: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() },
  uninstallMCPPlugin: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) =>
      params?.name ? `${key}:${params.name}` : key,
  }),
}));

vi.mock('react-router', () => ({
  useNavigate: () => mocks.navigate,
  useSearchParams: () => [mocks.searchParams, mocks.setSearchParams],
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: mocks.toast,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  getActiveWorkspaceSlug: () => mocks.activeWorkspaceSlug,
}));

vi.mock('@/features/MCPPluginDetail/DetailProvider', () => ({
  useDetailContext: () => mocks.detailContext,
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: (action: 'create_content' | 'edit_own_content') => mocks.permissions[action],
}));

vi.mock('@/layout/AuthProvider/MarketAuth', () => ({
  useMarketAuth: () => ({
    isAuthenticated: mocks.isAuthenticated,
    isLoading: mocks.isAuthLoading,
    signIn: mocks.signIn,
  }),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (s: { isSignedIn?: boolean }) => unknown) =>
    selector({ isSignedIn: mocks.isLogin }),
}));

vi.mock('@/store/tool', () => ({
  useToolStore: (selector: (s: any) => unknown) =>
    selector({
      installMCPPlugin: mocks.installMCPPlugin,
      installedPlugins: mocks.installed ? [{ identifier: mocks.detailContext.identifier }] : [],
      installedPluginsReplica: {
        entries: mocks.isInstalledPluginsConfirmed
          ? { [INSTALLED_PLUGINS_KEY]: { source: 'server' } }
          : {},
      },
      uninstallMCPPlugin: mocks.uninstallMCPPlugin,
    }),
}));

describe('useMcpActionButton', () => {
  let updateAgentConfigById: ReturnType<typeof vi.fn>;
  let refreshBuiltinAgent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.activeWorkspaceSlug = null;
    mocks.detailContext = {
      haveCloudEndpoint: false,
      identifier: 'context7',
      name: 'Context7',
    };
    mocks.installed = false;
    mocks.isAuthLoading = false;
    mocks.isAuthenticated = true;
    mocks.isInstalledPluginsConfirmed = true;
    mocks.isLogin = true;
    mocks.permissions = {
      create_content: { allowed: true, reason: undefined },
      edit_own_content: { allowed: true, reason: undefined },
    };
    mocks.searchParams = new URLSearchParams();
    mocks.setSearchParams.mockReset().mockImplementation((updater: any) => {
      mocks.searchParams =
        typeof updater === 'function' ? updater(mocks.searchParams) : new URLSearchParams(updater);
    });
    mocks.navigate.mockReset();
    mocks.installMCPPlugin.mockReset().mockResolvedValue(true);
    mocks.uninstallMCPPlugin.mockReset().mockResolvedValue(undefined);
    mocks.signIn.mockReset().mockResolvedValue(1);
    Object.values(mocks.toast).forEach((fn) => fn.mockReset());

    updateAgentConfigById = vi.fn().mockResolvedValue(undefined);
    refreshBuiltinAgent = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(useAgentStore, 'getState').mockReturnValue({
      agentMap: { agt_inbox: { plugins: ['existing-tool'] } },
      builtinAgentIdMap: { [INBOX_SESSION_ID]: 'agt_inbox' },
      refreshBuiltinAgent,
      updateAgentConfigById,
    } as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('tryInChat (installed CTA)', () => {
    it('enables the MCP plugin on inbox agent and navigates with starter prompt', async () => {
      mocks.installed = true;
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.tryInChat();
      });

      expect(updateAgentConfigById).toHaveBeenCalledWith(
        'agt_inbox',
        {
          plugins: ['existing-tool', { identifier: 'context7', mode: 'pinned' }],
        },
        { showErrorMessage: false },
      );
      expect(mocks.navigate).toHaveBeenCalledTimes(1);
      const target = new URL(mocks.navigate.mock.calls[0][0], 'https://app.lobehub.com');
      expect(target.pathname).toBe('/agent/inbox');
      expect(target.searchParams.get('message')).toBe(
        'mcp.details.sidebar.tryInChatPrompt:Context7',
      );
    });

    it('uses workspace-aware /agent/inbox path when inside a workspace', async () => {
      mocks.installed = true;
      mocks.activeWorkspaceSlug = 'design-team';
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.tryInChat();
      });

      const target = new URL(mocks.navigate.mock.calls[0][0], 'https://app.lobehub.com');
      expect(target.pathname).toBe('/design-team/agent/inbox');
      expect(target.searchParams.get('message')).toBe(
        'mcp.details.sidebar.tryInChatPrompt:Context7',
      );
    });

    it('skips plugin config mutation when user lacks edit permission but still opens chat', async () => {
      mocks.installed = true;
      mocks.permissions.edit_own_content = { allowed: false, reason: 'Read-only config' };
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.tryInChat();
      });

      expect(updateAgentConfigById).not.toHaveBeenCalled();
      expect(mocks.navigate).toHaveBeenCalledTimes(1);
    });

    it('skips plugin config mutation when signed out but still navigates', async () => {
      mocks.installed = true;
      mocks.isLogin = false;
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.tryInChat();
      });

      expect(refreshBuiltinAgent).not.toHaveBeenCalled();
      expect(updateAgentConfigById).not.toHaveBeenCalled();
      expect(mocks.navigate).toHaveBeenCalledTimes(1);
    });

    it('blocks tryInChat for view-only members without create_content permission', async () => {
      mocks.installed = true;
      mocks.permissions.create_content = { allowed: false, reason: 'View-only member' };
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.tryInChat();
      });

      expect(updateAgentConfigById).not.toHaveBeenCalled();
      expect(mocks.navigate).not.toHaveBeenCalled();
      expect(result.current.canCreate).toBe(false);
      expect(result.current.createBlockedReason).toBe('View-only member');
    });
  });

  describe('installPlugin and uninstallPlugin', () => {
    it('shows success toast only when installation completes', async () => {
      mocks.installMCPPlugin.mockResolvedValueOnce(true);
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.installPlugin();
      });

      expect(mocks.installMCPPlugin).toHaveBeenCalledWith('context7');
      expect(mocks.toast.success).toHaveBeenCalledWith('mcp.details.sidebar.installSuccess');
    });

    it('does not show success toast when install pauses for config or OAuth', async () => {
      mocks.installMCPPlugin.mockResolvedValueOnce(false);
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.installPlugin();
      });

      expect(mocks.toast.success).not.toHaveBeenCalled();
    });

    it('prompts market auth before installing an unauthenticated cloud MCP on click', async () => {
      mocks.detailContext.haveCloudEndpoint = true;
      mocks.isAuthenticated = false;
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.installPlugin();
      });

      expect(mocks.signIn).toHaveBeenCalledWith('mcp');
      expect(mocks.installMCPPlugin).toHaveBeenCalledWith('context7');
    });

    it('guards install and uninstall against missing permissions', async () => {
      mocks.permissions.edit_own_content = { allowed: false, reason: 'No edit permission' };
      const { result } = renderHook(() => useMcpActionButton());

      await act(async () => {
        await result.current.installPlugin();
        await result.current.uninstallPlugin();
      });

      expect(mocks.installMCPPlugin).not.toHaveBeenCalled();
      expect(mocks.uninstallMCPPlugin).not.toHaveBeenCalled();
      expect(result.current.canInstall).toBe(false);
      expect(result.current.installBlockedReason).toBe('No edit permission');
    });

    it('releases uninstall loading state even if uninstallMCPPlugin rejects', async () => {
      mocks.installed = true;
      mocks.uninstallMCPPlugin.mockRejectedValueOnce(new Error('network error'));
      const { result } = renderHook(() => useMcpActionButton());

      await expect(
        act(async () => {
          await result.current.uninstallPlugin();
        }),
      ).rejects.toThrow('network error');

      expect(result.current.isUninstalling).toBe(false);
    });
  });

  describe('autoInstall query param', () => {
    it('auto-installs once and strips autoInstall while preserving other params', async () => {
      mocks.searchParams = new URLSearchParams('autoInstall=1&utm_source=landing');

      renderHook(() => useMcpActionButton());

      await waitFor(() => {
        expect(mocks.installMCPPlugin).toHaveBeenCalledTimes(1);
      });

      expect(mocks.installMCPPlugin).toHaveBeenCalledWith('context7');
      expect(mocks.setSearchParams).toHaveBeenCalledWith(expect.any(Function), { replace: true });
      expect(mocks.searchParams.get('autoInstall')).toBeNull();
      expect(mocks.searchParams.get('utm_source')).toBe('landing');
    });

    it('waits until installed plugins are server-confirmed before deciding', async () => {
      mocks.searchParams = new URLSearchParams('autoInstall=1');
      mocks.isInstalledPluginsConfirmed = false;

      const { rerender } = renderHook(() => useMcpActionButton());

      expect(mocks.installMCPPlugin).not.toHaveBeenCalled();
      expect(mocks.setSearchParams).not.toHaveBeenCalled();

      mocks.isInstalledPluginsConfirmed = true;
      rerender();

      await waitFor(() => {
        expect(mocks.installMCPPlugin).toHaveBeenCalledWith('context7');
      });
    });

    it('skips auto-install without calling signIn for unauthenticated cloud MCP', async () => {
      mocks.searchParams = new URLSearchParams('autoInstall=1');
      mocks.detailContext.haveCloudEndpoint = true;
      mocks.isAuthenticated = false;

      renderHook(() => useMcpActionButton());

      await waitFor(() => {
        expect(mocks.setSearchParams).toHaveBeenCalled();
      });

      expect(mocks.signIn).not.toHaveBeenCalled();
      expect(mocks.installMCPPlugin).not.toHaveBeenCalled();
      expect(mocks.searchParams.get('autoInstall')).toBeNull();
    });

    it('skips auto-install for view-only members and already-installed MCPs', async () => {
      mocks.searchParams = new URLSearchParams('autoInstall=1');
      mocks.permissions.create_content = { allowed: false, reason: 'View-only' };

      const { unmount } = renderHook(() => useMcpActionButton());
      await waitFor(() => expect(mocks.setSearchParams).toHaveBeenCalled());
      expect(mocks.installMCPPlugin).not.toHaveBeenCalled();
      unmount();

      mocks.setSearchParams.mockClear();
      mocks.permissions.create_content = { allowed: true, reason: undefined };
      mocks.installed = true;
      mocks.searchParams = new URLSearchParams('autoInstall=1');

      renderHook(() => useMcpActionButton());
      await waitFor(() => expect(mocks.setSearchParams).toHaveBeenCalled());
      expect(mocks.installMCPPlugin).not.toHaveBeenCalled();
    });
  });
});
