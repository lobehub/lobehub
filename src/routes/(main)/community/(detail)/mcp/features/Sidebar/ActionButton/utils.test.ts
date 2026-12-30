import { INBOX_SESSION_ID } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';

import {
  buildTryInChatUrl,
  ensureInboxPluginEnabled,
  isAutoInstallRequested,
  resolveAutoInstallAction,
} from './utils';

describe('ActionButton utils', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('isAutoInstallRequested', () => {
    it('recognizes 1 and true as auto-install requests', () => {
      expect(isAutoInstallRequested(new URLSearchParams('autoInstall=1'))).toBe(true);
      expect(isAutoInstallRequested(new URLSearchParams('autoInstall=true'))).toBe(true);
    });

    it('rejects absent or falsy values', () => {
      expect(isAutoInstallRequested(new URLSearchParams(''))).toBe(false);
      expect(isAutoInstallRequested(new URLSearchParams('autoInstall=0'))).toBe(false);
      expect(isAutoInstallRequested(new URLSearchParams('autoInstall=false'))).toBe(false);
    });
  });

  describe('buildTryInChatUrl', () => {
    it('builds personal /agent/inbox URL with encoded message', () => {
      const url = buildTryInChatUrl({
        activeWorkspaceSlug: null,
        message: 'Try Context7 & check docs? 中文测试',
      });

      expect(url.startsWith('/agent/inbox?message=')).toBe(true);
      const parsed = new URL(url, 'https://app.lobehub.com');
      expect(parsed.pathname).toBe('/agent/inbox');
      expect(parsed.searchParams.get('message')).toBe('Try Context7 & check docs? 中文测试');
    });

    it('prefixes URL with active workspace slug', () => {
      const url = buildTryInChatUrl({
        activeWorkspaceSlug: 'acme-team',
        message: 'Hello MCP',
      });

      const parsed = new URL(url, 'https://app.lobehub.com');
      expect(parsed.pathname).toBe('/acme-team/agent/inbox');
      expect(parsed.searchParams.get('message')).toBe('Hello MCP');
    });

    it('omits message param when message is undefined or blank', () => {
      expect(
        buildTryInChatUrl({
          activeWorkspaceSlug: 'acme-team',
        }),
      ).toBe('/acme-team/agent/inbox');

      expect(
        buildTryInChatUrl({
          activeWorkspaceSlug: null,
          message: '   ',
        }),
      ).toBe('/agent/inbox');
    });
  });

  describe('ensureInboxPluginEnabled', () => {
    const mockAgentStore = (overrides: Record<string, any> = {}) => {
      const refreshBuiltinAgent = vi.fn().mockResolvedValue(undefined);
      const updateAgentConfigById = vi.fn().mockResolvedValue(undefined);
      const state = {
        agentMap: {
          agt_inbox: { plugins: ['existing-plugin'] },
        },
        builtinAgentIdMap: {
          [INBOX_SESSION_ID]: 'agt_inbox',
        },
        refreshBuiltinAgent,
        updateAgentConfigById,
        ...overrides,
      };
      vi.spyOn(useAgentStore, 'getState').mockReturnValue(state as any);
      return { refreshBuiltinAgent, state, updateAgentConfigById };
    };

    it('skips when user cannot edit or is not logged in', async () => {
      const { refreshBuiltinAgent, updateAgentConfigById } = mockAgentStore();

      await expect(
        ensureInboxPluginEnabled({ canEdit: false, identifier: 'context7', isLogin: true }),
      ).resolves.toEqual({ enabled: false, updated: false });

      await expect(
        ensureInboxPluginEnabled({ canEdit: true, identifier: 'context7', isLogin: false }),
      ).resolves.toEqual({ enabled: false, updated: false });

      expect(refreshBuiltinAgent).not.toHaveBeenCalled();
      expect(updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('pins the MCP plugin on inbox agent without overwriting existing plugins', async () => {
      const { updateAgentConfigById } = mockAgentStore({
        agentMap: {
          agt_inbox: { plugins: ['legacy-plugin', { identifier: 'other', mode: 'disabled' }] },
        },
      });

      const result = await ensureInboxPluginEnabled({
        canEdit: true,
        identifier: 'context7',
        isLogin: true,
      });

      expect(result).toEqual({ enabled: true, updated: true });
      expect(updateAgentConfigById).toHaveBeenCalledWith(
        'agt_inbox',
        {
          plugins: [
            'legacy-plugin',
            { identifier: 'other', mode: 'disabled' },
            { identifier: 'context7', mode: 'pinned' },
          ],
        },
        { showErrorMessage: false },
      );
    });

    it('does not write again when plugin is already pinned as legacy string or object', async () => {
      const legacy = mockAgentStore({
        agentMap: { agt_inbox: { plugins: ['context7'] } },
      });

      await expect(
        ensureInboxPluginEnabled({ canEdit: true, identifier: 'context7', isLogin: true }),
      ).resolves.toEqual({ enabled: true, updated: false });
      expect(legacy.updateAgentConfigById).not.toHaveBeenCalled();

      const objectEntry = mockAgentStore({
        agentMap: { agt_inbox: { plugins: [{ identifier: 'context7', mode: 'pinned' }] } },
      });

      await expect(
        ensureInboxPluginEnabled({ canEdit: true, identifier: 'context7', isLogin: true }),
      ).resolves.toEqual({ enabled: true, updated: false });
      expect(objectEntry.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('upgrades a disabled entry to pinned in place without duplicating', async () => {
      const { updateAgentConfigById } = mockAgentStore({
        agentMap: {
          agt_inbox: { plugins: [{ identifier: 'context7', mode: 'disabled' }] },
        },
      });

      await expect(
        ensureInboxPluginEnabled({ canEdit: true, identifier: 'context7', isLogin: true }),
      ).resolves.toEqual({ enabled: true, updated: true });

      expect(updateAgentConfigById).toHaveBeenCalledWith(
        'agt_inbox',
        { plugins: [{ identifier: 'context7', mode: 'pinned' }] },
        { showErrorMessage: false },
      );
    });

    it('refreshes builtin inbox agent when not yet hydrated', async () => {
      const updateAgentConfigById = vi.fn().mockResolvedValue(undefined);
      const state: any = {
        agentMap: {},
        builtinAgentIdMap: {},
        refreshBuiltinAgent: vi.fn().mockImplementation(async () => {
          state.builtinAgentIdMap[INBOX_SESSION_ID] = 'agt_inbox_fresh';
          state.agentMap.agt_inbox_fresh = { plugins: [] };
        }),
        updateAgentConfigById,
      };
      vi.spyOn(useAgentStore, 'getState').mockReturnValue(state);

      await expect(
        ensureInboxPluginEnabled({ canEdit: true, identifier: 'context7', isLogin: true }),
      ).resolves.toEqual({ enabled: true, updated: true });

      expect(state.refreshBuiltinAgent).toHaveBeenCalledWith(INBOX_SESSION_ID);
      expect(updateAgentConfigById).toHaveBeenCalledWith(
        'agt_inbox_fresh',
        { plugins: [{ identifier: 'context7', mode: 'pinned' }] },
        { showErrorMessage: false },
      );
    });

    it('degrades gracefully when refreshBuiltinAgent or updateAgentConfigById fails', async () => {
      mockAgentStore({
        agentMap: {},
        builtinAgentIdMap: {},
        refreshBuiltinAgent: vi.fn().mockRejectedValue(new Error('network down')),
      });

      await expect(
        ensureInboxPluginEnabled({ canEdit: true, identifier: 'context7', isLogin: true }),
      ).resolves.toEqual({ enabled: false, updated: false });

      mockAgentStore({
        updateAgentConfigById: vi.fn().mockRejectedValue(new Error('save failed')),
      });

      await expect(
        ensureInboxPluginEnabled({ canEdit: true, identifier: 'context7', isLogin: true }),
      ).resolves.toEqual({ enabled: false, updated: false });
    });
  });

  describe('resolveAutoInstallAction', () => {
    const base = {
      canCreate: true,
      canEdit: true,
      hasAutoInstallParam: true,
      identifier: 'context7',
      installed: false,
      isAuthLoading: false,
      isAuthenticated: true,
      isCloudMcp: false,
      isInstalledPluginsConfirmed: true,
      isLogin: true,
    };

    it('returns install when all prerequisites are satisfied', () => {
      expect(resolveAutoInstallAction(base)).toBe('install');
      expect(resolveAutoInstallAction({ ...base, isCloudMcp: true })).toBe('install');
    });

    it('waits while auth state or installed plugins list is still hydrating', () => {
      expect(resolveAutoInstallAction({ ...base, isLogin: undefined })).toBe('wait');
      expect(resolveAutoInstallAction({ ...base, isAuthLoading: true })).toBe('wait');
      expect(resolveAutoInstallAction({ ...base, isInstalledPluginsConfirmed: false })).toBe(
        'wait',
      );
    });

    it('skips when already installed, unauthenticated, or lacking permissions', () => {
      expect(resolveAutoInstallAction({ ...base, hasAutoInstallParam: false })).toBe('skip');
      expect(resolveAutoInstallAction({ ...base, identifier: undefined })).toBe('skip');
      expect(resolveAutoInstallAction({ ...base, isLogin: false })).toBe('skip');
      expect(resolveAutoInstallAction({ ...base, installed: true })).toBe('skip');
      expect(resolveAutoInstallAction({ ...base, canCreate: false })).toBe('skip');
      expect(resolveAutoInstallAction({ ...base, canEdit: false })).toBe('skip');
      expect(resolveAutoInstallAction({ ...base, isAuthenticated: false, isCloudMcp: true })).toBe(
        'skip',
      );
    });
  });
});
