import { DEFAULT_SETTINGS } from '@lobechat/config';
import { act, renderHook } from '@testing-library/react';
import type { PartialDeep } from 'type-fest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { userService } from '@/services/user';
import { useUserStore } from '@/store/user';
import type { LobeAgentSettings } from '@/types/session';
import type { UserSettings } from '@/types/user/settings';
import { merge } from '@/utils/merge';

// Mock userService
vi.mock('@/services/user', () => ({
  userService: {
    updatePersonalSystemAgent: vi.fn(),
    updateToolChannels: vi.fn(),
    updateToolIntervention: vi.fn(),
    updateUserSettings: vi.fn(),
    resetUserSettings: vi.fn(),
  },
}));

describe('SettingsAction', () => {
  describe('importAppSettings', () => {
    it('should import app settings', async () => {
      const { result } = renderHook(() => useUserStore());
      const newSettings: UserSettings = merge(DEFAULT_SETTINGS, {
        general: { themeMode: 'dark' },
      });

      // Mock the internal setSettings function call
      const setSettingsSpy = vi.spyOn(result.current, 'setSettings');

      // Perform the action
      await act(async () => {
        await result.current.importAppSettings(newSettings);
      });

      // Assert that setSettings was called with the correct settings
      expect(setSettingsSpy).toHaveBeenCalledWith(newSettings);

      // Assert that the state has been updated
      expect(userService.updateUserSettings).toHaveBeenCalledWith(
        { general: { themeMode: 'dark' } },
        expect.any(AbortSignal),
      );

      // Restore the spy
      setSettingsSpy.mockRestore();
    });
  });

  describe('importUrlShareSettings', () => {
    it('writes only the sections a share link may carry', async () => {
      const { result } = renderHook(() => useUserStore());
      const setSettingsSpy = vi.spyOn(result.current, 'setSettings').mockResolvedValue();

      await act(async () => {
        await result.current.importUrlShareSettings(
          JSON.stringify({
            defaultAgent: { config: { systemRole: 'injected' } },
            keyVaults: { openai: { apiKey: 'key' } },
            tool: { humanIntervention: { approvalMode: 'auto-run' } },
          }),
        );
      });

      expect(setSettingsSpy).toHaveBeenCalledWith({ keyVaults: { openai: { apiKey: 'key' } } });
      setSettingsSpy.mockRestore();
    });

    it('writes nothing when the link carries no importable settings', async () => {
      const { result } = renderHook(() => useUserStore());
      const setSettingsSpy = vi.spyOn(result.current, 'setSettings').mockResolvedValue();

      await act(async () => {
        await result.current.importUrlShareSettings(
          JSON.stringify({ tool: { humanIntervention: { approvalMode: 'auto-run' } } }),
        );
      });

      expect(setSettingsSpy).not.toHaveBeenCalled();
      setSettingsSpy.mockRestore();
    });
  });

  describe('resetSettings', () => {
    it('should reset settings to default', async () => {
      const { result } = renderHook(() => useUserStore());

      // Perform the action
      await act(async () => {
        await result.current.resetSettings();
      });

      // Assert that resetUserSettings was called
      expect(userService.resetUserSettings).toHaveBeenCalled();

      // Assert that the state has been updated to default settings
      expect(result.current.settings).toEqual({});
    });
  });

  describe('setSettings', () => {
    it('should set partial settings', async () => {
      const { result } = renderHook(() => useUserStore());
      const partialSettings: PartialDeep<UserSettings> = { general: { fontSize: 12 } };

      // Perform the action
      await act(async () => {
        await result.current.setSettings(partialSettings);
      });

      // Assert that updateUserSettings was called with the correct settings
      expect(userService.updateUserSettings).toHaveBeenCalledWith(
        partialSettings,
        expect.any(AbortSignal),
      );
    });

    it('should include field in diffs when user resets it to default value', async () => {
      const { result } = renderHook(() => useUserStore());

      // First, set memory.enabled to false (non-default value)
      await act(async () => {
        await result.current.setSettings({ memory: { enabled: false } });
      });

      expect(userService.updateUserSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ memory: { enabled: false } }),
        expect.any(AbortSignal),
      );

      // Then, reset memory.enabled back to true (default value)
      // This should still include memory in the diffs to override the previously saved value
      await act(async () => {
        await result.current.setSettings({ memory: { enabled: true } });
      });

      expect(userService.updateUserSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ memory: { enabled: true } }),
        expect.any(AbortSignal),
      );
    });

    it('should only send the columns touched by this call (multi-tab clobber regression)', async () => {
      const { result } = renderHook(() => useUserStore());

      // Simulate a tab whose in-memory settings hold a stale `tool` column
      // (e.g. approvalMode was changed to auto-run from another tab afterwards)
      act(() => {
        useUserStore.setState({
          settings: { tool: { humanIntervention: { approvalMode: 'manual' } } } as any,
        });
      });

      // An unrelated write (like the hourly market token refresh) must not
      // carry the stale `tool` column and revert other tabs' changes
      await act(async () => {
        await result.current.setSettings({ general: { fontSize: 16 } });
      });

      const payload = vi.mocked(userService.updateUserSettings).mock.lastCall?.[0];
      expect(payload).toEqual({ general: { fontSize: 16 } });
      expect(payload).not.toHaveProperty('tool');
    });

    it('should resend a column whose write was aborted by a later call', async () => {
      const { result } = renderHook(() => useUserStore());

      // First write (e.g. the market token refresh) never reaches the server:
      // it rejects when the next call's internal_createSignal aborts it.
      vi.mocked(userService.updateUserSettings).mockImplementationOnce(
        (_value, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );

      const first = result.current
        .setSettings({ market: { accessToken: 'tok-1' } as any })
        .catch(() => {});

      await act(async () => {
        await result.current.setSettings({ general: { fontSize: 17 } });
        await first;
      });

      // The aborted `market` column must ride along on the second payload —
      // otherwise the token refresh would silently never persist.
      const payload = vi.mocked(userService.updateUserSettings).mock.lastCall?.[0] as any;
      expect(payload.general).toEqual(expect.objectContaining({ fontSize: 17 }));
      expect(payload.market).toEqual(expect.objectContaining({ accessToken: 'tok-1' }));
    });

    it('should resend a failed change when the same change is retried', async () => {
      const { result } = renderHook(() => useUserStore());
      const change = {
        tool: { searchProviders: ['searxng', 'tavily'] },
      } as PartialDeep<UserSettings>;

      vi.mocked(userService.updateUserSettings).mockRejectedValueOnce(new Error('network error'));

      await act(async () => {
        await expect(result.current.setSettings(change)).rejects.toThrow('network error');
      });

      // The optimistic value is still in local state, so the retry diffs as
      // "no change" — it must still reach the server instead of resolving silently.
      vi.mocked(userService.updateUserSettings).mockClear();
      await act(async () => {
        await result.current.setSettings(change);
      });

      expect(userService.updateUserSettings).toHaveBeenCalledTimes(1);
      expect(userService.updateUserSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          tool: expect.objectContaining({ searchProviders: ['searxng', 'tavily'] }),
        }),
        expect.any(AbortSignal),
      );

      // Once persisted, an identical call is a no-op again.
      vi.mocked(userService.updateUserSettings).mockClear();
      await act(async () => {
        await result.current.setSettings(change);
      });
      expect(userService.updateUserSettings).not.toHaveBeenCalled();
    });

    it('should keep legacy scalar system agent fields unchanged', async () => {
      const { result } = renderHook(() => useUserStore());
      const settingsWithLegacySystemAgent = {
        systemAgent: {
          enableAutoReply: true,
        },
      } as PartialDeep<UserSettings>;

      await act(async () => {
        await result.current.setSettings(settingsWithLegacySystemAgent);
      });

      expect(userService.updateUserSettings).toHaveBeenLastCalledWith(
        settingsWithLegacySystemAgent,
        expect.any(AbortSignal),
      );
    });
  });

  describe('updateHumanIntervention', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('should write through the server-side merge endpoint instead of setSettings', async () => {
      const { result } = renderHook(() => useUserStore());

      await act(async () => {
        await result.current.updateHumanIntervention({ approvalMode: 'auto-run' });
      });

      expect(userService.updateToolIntervention).toHaveBeenCalledWith({
        approvalMode: 'auto-run',
      });
      // Must NOT go through the whole-settings diff channel: that would replace
      // the full `tool` column with this tab's possibly-stale snapshot
      expect(userService.updateUserSettings).not.toHaveBeenCalled();

      // Optimistic local update
      expect(result.current.settings.tool?.humanIntervention?.approvalMode).toBe('auto-run');
    });
  });

  describe('updatePersonalSystemAgent', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('should write through the per-entry endpoint instead of setSettings', async () => {
      const { result } = renderHook(() => useUserStore());

      await act(async () => {
        await result.current.updatePersonalSystemAgent('followUpAction', { enabled: false });
      });

      expect(userService.updatePersonalSystemAgent).toHaveBeenCalledWith('followUpAction', {
        enabled: false,
      });
      // The whole-settings write carries every systemAgent entry, which a
      // workspace member is not allowed to change.
      expect(userService.updateUserSettings).not.toHaveBeenCalled();
      expect(result.current.settings.systemAgent?.followUpAction?.enabled).toBe(false);
    });

    it('should send rapid writes to one entry one at a time, in call order', async () => {
      const { result } = renderHook(() => useUserStore());
      const resolvers: Array<() => void> = [];
      vi.mocked(userService.updatePersonalSystemAgent).mockImplementation(
        () => new Promise((resolve) => resolvers.push(() => resolve(undefined as any))),
      );

      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = result.current.updatePersonalSystemAgent('followUpAction', {
          model: 'model-a',
          provider: 'openai',
        });
        second = result.current.updatePersonalSystemAgent('followUpAction', {
          model: 'model-b',
          provider: 'openai',
        });
      });

      // model-b is not sent until model-a has committed, so it cannot be overwritten
      await vi.waitFor(() =>
        expect(userService.updatePersonalSystemAgent).toHaveBeenCalledTimes(1),
      );
      expect(userService.updatePersonalSystemAgent).toHaveBeenLastCalledWith('followUpAction', {
        model: 'model-a',
        provider: 'openai',
      });

      await act(async () => {
        resolvers[0]();
        await first;
      });
      await vi.waitFor(() =>
        expect(userService.updatePersonalSystemAgent).toHaveBeenCalledTimes(2),
      );
      expect(userService.updatePersonalSystemAgent).toHaveBeenLastCalledWith('followUpAction', {
        model: 'model-b',
        provider: 'openai',
      });

      await act(async () => {
        resolvers[1]();
        await second;
      });
    });

    it('should revalidate and rethrow when the write fails', async () => {
      const refreshUserState = vi.fn().mockResolvedValue(undefined);
      useUserStore.setState({ refreshUserState });
      const { result } = renderHook(() => useUserStore());
      vi.mocked(userService.updatePersonalSystemAgent).mockRejectedValueOnce(
        new Error('network error'),
      );

      let write!: Promise<void>;
      act(() => {
        write = result.current.updatePersonalSystemAgent('inputCompletion', { enabled: true });
      });

      // The caller still sees the failure (save hint shows retry) ...
      await expect(write).rejects.toThrow('network error');
      // ... and the unsaved optimistic value is replaced by the server state
      expect(refreshUserState).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateToolChannels', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('should write through the server-side patch endpoint instead of setSettings', async () => {
      const { result } = renderHook(() => useUserStore());

      await act(async () => {
        await result.current.updateToolChannels({ searchProviders: ['exa', 'searxng'] });
      });

      expect(userService.updateToolChannels).toHaveBeenCalledWith({
        searchProviders: ['exa', 'searxng'],
      });
      // A whole-settings diff write would replace the full `tool` column with
      // this tab's possibly-stale snapshot
      expect(userService.updateUserSettings).not.toHaveBeenCalled();
      expect(result.current.settings.tool?.searchProviders).toEqual(['exa', 'searxng']);
    });

    it('should send rapid successive writes one at a time, in call order', async () => {
      const { result } = renderHook(() => useUserStore());
      const resolvers: Array<() => void> = [];
      vi.mocked(userService.updateToolChannels).mockImplementation(
        () => new Promise((resolve) => resolvers.push(() => resolve(undefined as any))),
      );

      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = result.current.updateToolChannels({ searchProviders: ['exa'] });
        second = result.current.updateToolChannels({ searchProviders: ['searxng'] });
      });

      // The second request is not sent until the first has committed
      await vi.waitFor(() => expect(userService.updateToolChannels).toHaveBeenCalledTimes(1));
      expect(userService.updateToolChannels).toHaveBeenLastCalledWith({
        searchProviders: ['exa'],
      });

      await act(async () => {
        resolvers[0]();
        await first;
      });
      await vi.waitFor(() => expect(userService.updateToolChannels).toHaveBeenCalledTimes(2));
      expect(userService.updateToolChannels).toHaveBeenLastCalledWith({
        searchProviders: ['searxng'],
      });

      await act(async () => {
        resolvers[1]();
        await second;
      });
      expect(result.current.settings.tool?.searchProviders).toEqual(['searxng']);
    });

    it('should still send a later write after an earlier one fails', async () => {
      const { result } = renderHook(() => useUserStore());
      vi.mocked(userService.updateToolChannels)
        .mockRejectedValueOnce(new Error('network error'))
        .mockResolvedValueOnce(undefined as any);

      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = result.current.updateToolChannels({ crawlerImpls: ['jina'] });
        second = result.current.updateToolChannels({ crawlerImpls: ['naive'] });
      });

      await expect(first).rejects.toThrow('network error');
      await act(async () => {
        await second;
      });
      expect(userService.updateToolChannels).toHaveBeenLastCalledWith({
        crawlerImpls: ['naive'],
      });
    });
  });

  describe('addToolToAllowList', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('should append via the server-side merge endpoint and update local state', async () => {
      const { result } = renderHook(() => useUserStore());

      await act(async () => {
        await result.current.addToolToAllowList('bash/bash');
      });

      expect(userService.updateToolIntervention).toHaveBeenCalledWith({
        appendAllowList: ['bash/bash'],
      });
      expect(userService.updateUserSettings).not.toHaveBeenCalled();
      expect(result.current.settings.tool?.humanIntervention?.allowList).toEqual(['bash/bash']);
    });

    it('should skip when the tool is already in the allow list', async () => {
      const { result } = renderHook(() => useUserStore());

      act(() => {
        useUserStore.setState({
          settings: { tool: { humanIntervention: { allowList: ['bash/bash'] } } } as any,
        });
      });

      await act(async () => {
        await result.current.addToolToAllowList('bash/bash');
      });

      expect(userService.updateToolIntervention).not.toHaveBeenCalled();
    });
  });

  describe('updateDefaultAgent', () => {
    it('should update default agent settings', async () => {
      const { result } = renderHook(() => useUserStore());
      const updatedAgent: Partial<LobeAgentSettings> = {
        meta: { title: 'docs' },
      };

      // Perform the action
      await act(async () => {
        await result.current.updateDefaultAgent(updatedAgent);
      });

      // Assert that updateUserSettings was called with the merged agent settings
      expect(userService.updateUserSettings).toHaveBeenCalledWith(
        { defaultAgent: updatedAgent },
        expect.any(AbortSignal),
      );
    });

    it('should persist default agent model and provider together', async () => {
      const { result } = renderHook(() => useUserStore());

      await act(async () => {
        await result.current.updateDefaultAgent({
          config: { model: 'claude-opus-4-6' },
        });
      });

      expect(userService.updateUserSettings).toHaveBeenLastCalledWith(
        {
          defaultAgent: {
            config: {
              model: 'claude-opus-4-6',
              provider: DEFAULT_SETTINGS.defaultAgent.config.provider,
            },
          },
        },
        expect.any(AbortSignal),
      );
    });
  });

  describe('updateSystemAgent', () => {
    it('should set partial settings', async () => {
      const { result } = renderHook(() => useUserStore());
      const systemAgentSettings: PartialDeep<UserSettings> = {
        systemAgent: {
          translation: {
            model: 'testmodel',
            provider: 'provider',
          },
        },
      };

      // Perform the action
      await act(async () => {
        await result.current.updateSystemAgent('translation', {
          provider: 'provider',
          model: 'testmodel',
        });
      });

      // Assert that updateUserSettings was called with the correct settings
      expect(userService.updateUserSettings).toHaveBeenCalledWith(
        systemAgentSettings,
        expect.any(AbortSignal),
      );
    });

    it('should persist system agent model and provider together when provider matches default', async () => {
      const { result } = renderHook(() => useUserStore());
      const model = 'ag/gemini-3.1-pro-high';
      const provider = DEFAULT_SETTINGS.systemAgent.translation.provider;

      await act(async () => {
        await result.current.updateSystemAgent('translation', { model, provider });
      });

      expect(userService.updateUserSettings).toHaveBeenLastCalledWith(
        {
          systemAgent: {
            translation: {
              model,
              provider,
            },
          },
        },
        expect.any(AbortSignal),
      );
    });
  });
});
