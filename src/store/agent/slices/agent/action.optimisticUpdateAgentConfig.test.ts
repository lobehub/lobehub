import { DEFAULT_AGENT_CONFIG } from '@lobechat/const';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { replicaKeys } from '@/libs/replica';
import { setScopedMutate } from '@/libs/swr';
import { getCacheScope } from '@/libs/swr/useCacheScope';
import { agentService } from '@/services/agent';
import type { LobeAgentConfig } from '@/types/agent';

import { useAgentStore } from '../../store';
import { setupAgentActions } from './testSetup';

vi.mock('@/services/agent', async () => (await import('./testUtils')).mockAgents());
vi.mock('@/services/agentDocument', async () => (await import('./testUtils')).mockDocuments());
vi.mock('@lobehub/ui', async (importOriginal) =>
  (await import('./testUtils')).mockUi(importOriginal),
);
vi.mock('swr', async (importOriginal) => (await import('./testUtils')).mockSwr(importOriginal));

setupAgentActions();

describe('AgentSlice Actions', () => {
  describe('optimisticUpdateAgentConfig', () => {
    it('requires a confirmed write before switching the engine', async () => {
      const chatConfig = { newTopicHarness: 'go-v1' as const };
      useAgentStore.setState({
        agentMap: { 'agent-1': { chatConfig: { newTopicHarness: 'legacy' } } },
      });
      const confirmed = useAgentStore.getState().agentMap['agent-1']?.chatConfig;
      const request = vi.mocked(agentService.updateAgentConfig).mockImplementationOnce(async () => {
        expect(useAgentStore.getState().agentMap['agent-1']?.chatConfig).toEqual(confirmed);
        throw new Error('denied');
      });
      await expect(
        useAgentStore
          .getState()
          .updateAgentConfigById(
            'agent-1',
            { chatConfig },
            { rethrow: true, showErrorMessage: false },
          ),
      ).rejects.toThrow('denied');
      expect(useAgentStore.getState().agentMap['agent-1']?.chatConfig).toEqual(confirmed);
      request.mockResolvedValueOnce({ success: true });
      await useAgentStore.getState().updateAgentConfigById('agent-1', { chatConfig });
      expect(useAgentStore.getState().agentMap['agent-1']?.chatConfig).toMatchObject(chatConfig);
    });

    it('shows other chat settings at once when the edit repeats the engine', async () => {
      const chatConfig = { historyCount: 3, newTopicHarness: 'legacy' as const };
      useAgentStore.setState({
        agentMap: { 'agent-1': { chatConfig: { historyCount: 8, newTopicHarness: 'legacy' } } },
      });
      vi.mocked(agentService.updateAgentConfig).mockImplementationOnce(async () => {
        expect(useAgentStore.getState().agentMap['agent-1']?.chatConfig).toMatchObject(chatConfig);
        return { success: true };
      });

      await useAgentStore.getState().updateAgentConfigById('agent-1', { chatConfig });

      expect(agentService.updateAgentConfig).toHaveBeenCalledOnce();
    });

    it.each([
      { executionTarget: 'sandbox' as const },
      { heterogeneousProvider: { apiConfig: { model: 'new-model', providerId: 'openai' } } },
    ])('ignores cached directory maps during unrelated settings updates: %j', async (patch) => {
      const workingDirByDevice = {
        'device-a': { path: '/a' },
        'device-b': {
          git: { activeWorktree: '/new-b-worktree' },
          path: '/new-b',
          repoType: 'git' as const,
        },
      };
      useAgentStore.setState({
        agentMap: { 'agent-1': { agencyConfig: { workingDirByDevice } } },
      });
      vi.mocked(agentService.updateAgentConfig).mockImplementation(async (_id, data) => {
        expect(data.agencyConfig).not.toHaveProperty('workingDirByDevice');
        expect(
          useAgentStore.getState().agentMap['agent-1']?.agencyConfig?.workingDirByDevice,
        ).toEqual(workingDirByDevice);
        return { success: true };
      });
      await useAgentStore.getState().updateAgentConfigById(
        'agent-1',
        {
          agencyConfig: {
            workingDirByDevice: { 'device-a': { path: '/a' }, 'device-b': { path: '/stale-b' } },
            ...patch,
          },
        },
        { rethrow: true },
      );
      expect(
        useAgentStore.getState().agentMap['agent-1']?.agencyConfig?.workingDirByDevice,
      ).toEqual(workingDirByDevice);
    });

    it.each([
      { path: '/repos/lobehub', repoType: 'github' as const },
      { path: '/plain-folder' },
      { git: { branch: 'main' }, path: '/repos/titu', repoType: 'github' as const },
      '/legacy-folder',
    ])(
      'replaces the selected directory in optimistic state and the saved payload: %j',
      async (selection) => {
        const agencyConfig = {
          executionTarget: 'local' as const,
          workingDirByDevice: {
            'device-a': {
              git: { activeWorktree: '/repos/titu-worktree', branch: 'master' },
              path: '/repos/titu',
              repoType: 'github' as const,
            },
            'device-b': '/remote/repo',
          },
        };
        useAgentStore.setState({ agentMap: { 'agent-1': { agencyConfig } } });
        vi.mocked(agentService.updateAgentConfig).mockImplementation(async (_id, data) => {
          expect(useAgentStore.getState().agentMap['agent-1']?.agencyConfig).toEqual({
            executionTarget: 'local',
            workingDirByDevice: { 'device-a': selection, 'device-b': '/remote/repo' },
          });
          expect(data.agencyConfig?.workingDirByDevice).toEqual({ 'device-a': selection });
          return {
            agent: {
              ...DEFAULT_AGENT_CONFIG,
              id: 'agent-1',
              agencyConfig: {
                ...agencyConfig,
                workingDirByDevice: { 'device-a': selection, 'device-b': '/remote/repo' },
              },
            },
            success: true,
          };
        });

        await act(async () => {
          await useAgentStore.getState().updateAgentConfigById(
            'agent-1',
            {
              agencyConfig: {
                workingDirByDevice: { 'device-a': selection, 'device-b': '/stale-sibling' },
              },
            },
            { replaceWorkingDirDeviceIds: ['device-a'], rethrow: true },
          );
        });

        expect(
          useAgentStore.getState().agentMap['agent-1']?.agencyConfig?.workingDirByDevice,
        ).toEqual({
          'device-a': selection,
          'device-b': '/remote/repo',
        });
      },
    );

    it.each([{ workingDirByDevice: { 'device-a': { path: '/new-a' } } }, {}])(
      'applies a confirmed directory map as a snapshot, including removed device entries: %j',
      async (confirmedAgencyConfig) => {
        useAgentStore.setState({
          agentMap: {
            'agent-1': {
              agencyConfig: { workingDirByDevice: { 'device-a': '/a', 'device-b': '/b' } },
            },
          },
        });
        vi.mocked(agentService.updateAgentConfig).mockResolvedValue({
          agent: { agencyConfig: confirmedAgencyConfig } as LobeAgentConfig,
          success: true,
        });

        await act(async () => {
          await useAgentStore.getState().updateAgentConfigById('agent-1', { model: 'new-model' });
        });

        expect(
          useAgentStore.getState().agentMap['agent-1']?.agencyConfig?.workingDirByDevice,
        ).toEqual(
          'workingDirByDevice' in confirmedAgencyConfig
            ? confirmedAgencyConfig.workingDirByDevice
            : undefined,
        );
      },
    );

    it('sends explicit directory deletion without replaying other devices', async () => {
      useAgentStore.setState({
        agentMap: {
          'agent-1': {
            agencyConfig: { workingDirByDevice: { 'device-a': '/a', 'device-b': '/b' } },
          },
        },
      });
      vi.mocked(agentService.updateAgentConfig).mockResolvedValue({
        agent: {
          ...DEFAULT_AGENT_CONFIG,
          id: 'agent-1',
          agencyConfig: { workingDirByDevice: { 'device-b': '/b' } },
        },
        success: true,
      });

      await act(async () => {
        await useAgentStore.getState().updateAgentConfigById(
          'agent-1',
          {
            agencyConfig: { workingDirByDevice: { 'device-a': undefined } },
          },
          { replaceWorkingDirDeviceIds: ['device-a'] },
        );
      });

      const [, payload] = vi.mocked(agentService.updateAgentConfig).mock.calls[0];
      expect(Object.keys(payload.agencyConfig?.workingDirByDevice ?? {})).toEqual(['device-a']);
      expect(payload.agencyConfig?.workingDirByDevice?.['device-a']).toBeUndefined();
      expect(
        useAgentStore.getState().agentMap['agent-1']?.agencyConfig?.workingDirByDevice,
      ).toEqual({
        'device-b': '/b',
      });
    });

    it('does not resend directory snapshots during unrelated agencyConfig updates', async () => {
      useAgentStore.setState({
        agentMap: {
          'agent-1': {
            agencyConfig: { executionTarget: 'local', workingDirByDevice: { 'device-a': '/a' } },
          },
        },
      });
      vi.mocked(agentService.updateAgentConfig).mockResolvedValue({ success: true });

      await act(async () => {
        await useAgentStore.getState().updateAgentConfigById('agent-1', {
          agencyConfig: { heterogeneousProvider: { effort: 'high' } },
        });
      });

      expect(agentService.updateAgentConfig).toHaveBeenCalledWith(
        'agent-1',
        { agencyConfig: { executionTarget: 'local', heterogeneousProvider: { effort: 'high' } } },
        expect.any(AbortSignal),
        undefined,
      );
      expect(
        useAgentStore.getState().agentMap['agent-1']?.agencyConfig?.workingDirByDevice,
      ).toEqual({
        'device-a': '/a',
      });
    });

    it('should perform optimistic update and then use API result', async () => {
      const { result } = renderHook(() => useAgentStore());

      vi.mocked(agentService.updateAgentConfig).mockResolvedValue({
        agent: { model: 'gpt-4', provider: 'openai' } as any,
        success: true,
      });

      act(() => {
        useAgentStore.setState({
          activeAgentId: 'agent-1',
          agentMap: { 'agent-1': { model: 'gpt-3.5-turbo' } },
        });
      });

      await act(async () => {
        await result.current.optimisticUpdateAgentConfig('agent-1', { model: 'gpt-4' });
      });

      // Should have the API returned data merged
      expect(result.current.agentMap['agent-1']).toEqual({
        model: 'gpt-4',
        provider: 'openai',
      });
    });

    it('should send the latest local agencyConfig when persisting a nested patch', async () => {
      const { result } = renderHook(() => useAgentStore());
      const latestAgencyConfig = {
        boundDeviceId: 'current-device',
        executionTarget: 'local',
        heterogeneousProvider: {
          command: 'claude',
          env: { CLAUDE_CODE_CRED_KEY: 'cred-key' },
          type: 'claude-code',
        },
        workingDirByDevice: { 'current-device': '/repos/lobehub' },
      } as const;
      const nextAgencyConfig = {
        ...latestAgencyConfig,
        heterogeneousProvider: { ...latestAgencyConfig.heterogeneousProvider, effort: 'high' },
      };

      vi.mocked(agentService.updateAgentConfig).mockResolvedValue({
        agent: { agencyConfig: nextAgencyConfig } as any,
        success: true,
      });

      act(() => {
        useAgentStore.setState({
          agentMap: { 'agent-1': { agencyConfig: latestAgencyConfig } as any },
        });
      });

      await act(async () => {
        await result.current.updateAgentConfigById('agent-1', {
          agencyConfig: { heterogeneousProvider: { effort: 'high' } },
        } as any);
      });

      expect(agentService.updateAgentConfig).toHaveBeenCalledWith(
        'agent-1',
        {
          agencyConfig: {
            boundDeviceId: nextAgencyConfig.boundDeviceId,
            executionTarget: nextAgencyConfig.executionTarget,
            heterogeneousProvider: nextAgencyConfig.heterogeneousProvider,
          },
        },
        expect.any(AbortSignal),
        undefined,
      );
    });

    it('confirms the saved response in the replica without another request', async () => {
      const { result } = renderHook(() => useAgentStore());
      const scopedMutate = vi.fn().mockResolvedValue(undefined);
      setScopedMutate(scopedMutate as any);

      vi.mocked(agentService.updateAgentConfig).mockResolvedValue({
        agent: { id: 'agent-1', model: 'model-b', provider: 'lobehub' } as any,
        success: true,
      });

      act(() => {
        useAgentStore.setState({
          agentMap: { 'agent-1': { id: 'agent-1', model: 'model-a', provider: 'lobehub' } },
        });
      });

      await act(async () => {
        await result.current.updateAgentConfigById('agent-1', {
          model: 'model-b',
          provider: 'lobehub',
        });
      });

      expect(agentService.getAgentConfigById).not.toHaveBeenCalled();
      expect(useAgentStore.getState().agentMap['agent-1']).toEqual({
        id: 'agent-1',
        model: 'model-b',
        provider: 'lobehub',
      });
      // Confirmed (and persisted) as a server value, not left as a local edit.
      expect(useAgentStore.getState().agentConfigReplica.entries['agent-1'].source).toBe('server');
    });

    it('should not refresh agent config SWR cache when save fails', async () => {
      const { result } = renderHook(() => useAgentStore());
      const scopedMutate = vi.fn().mockResolvedValue(undefined);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      setScopedMutate(scopedMutate as any);

      vi.mocked(agentService.updateAgentConfig).mockRejectedValue(new Error('save failed'));

      act(() => {
        useAgentStore.setState({
          agentMap: { 'agent-1': { id: 'agent-1', model: 'model-a', provider: 'lobehub' } },
        });
      });

      await act(async () => {
        await result.current.updateAgentConfigById('agent-1', {
          model: 'model-b',
          provider: 'lobehub',
        });
      });

      const configCacheMatchers = scopedMutate.mock.calls
        .map(([key]) => key)
        .filter((key): key is (candidate: unknown) => boolean => typeof key === 'function');
      expect(
        configCacheMatchers.some((matcher) =>
          matcher(
            replicaKeys.sync('agentConfig', 1, getCacheScope(), 'agent-1', { agentId: 'agent-1' }),
          ),
        ),
      ).toBe(false);
      expect(result.current.agentMap['agent-1']).toMatchObject({ model: 'model-b' });
    });
  });
});
