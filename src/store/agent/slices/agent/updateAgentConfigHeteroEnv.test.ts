import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createReplicaState } from '@/libs/replica';
import { agentService } from '@/services/agent';

import { useAgentStore } from '../../store';

vi.mock('@/services/agent', () => ({ agentService: { updateAgentConfig: vi.fn() } }));

const readEnv = () =>
  useAgentStore.getState().agentMap['agent-1']?.agencyConfig?.heterogeneousProvider?.env;

describe('updateAgentConfigById CLI environment variables', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAgentStore.setState({ agentConfigReplica: createReplicaState(), agentMap: {} });
  });

  it('removes a variable patched with undefined, here and on the server', async () => {
    const save = vi
      .mocked(agentService.updateAgentConfig)
      .mockResolvedValue({ success: true } as any);
    const { internal_dispatchAgentMap, updateAgentConfigById } = useAgentStore.getState();
    internal_dispatchAgentMap('agent-1', {
      agencyConfig: {
        heterogeneousProvider: { env: { API_KEY: 'sk', FLAG: '1' }, type: 'claude-code' },
      },
    });

    await updateAgentConfigById('agent-1', {
      agencyConfig: { heterogeneousProvider: { env: { API_KEY: undefined } } },
    });

    expect(readEnv()).toStrictEqual({ FLAG: '1' });
    // The server merges too, so the removal has to reach it.
    const sent = save.mock.calls[0][1].agencyConfig?.heterogeneousProvider?.env;
    expect(sent).toStrictEqual({ API_KEY: undefined, FLAG: '1' });
  });

  it('replaces savedHeterogeneousProviders snapshots atomically so deleted env vars stay deleted', async () => {
    const save = vi
      .mocked(agentService.updateAgentConfig)
      .mockResolvedValue({ success: true } as any);
    const { internal_dispatchAgentMap, updateAgentConfigById } = useAgentStore.getState();
    internal_dispatchAgentMap('agent-1', {
      agencyConfig: {
        heterogeneousProvider: { env: { FLAG: '1' }, type: 'claude-code' },
        savedHeterogeneousProviders: {
          'claude-code': {
            authMode: 'api',
            env: { API_KEY: 'old-secret', FLAG: '1' },
            type: 'claude-code',
          },
          'codex': {
            env: { CODEX_FLAG: 'yes' },
            type: 'codex',
          },
        },
      },
    });

    await updateAgentConfigById('agent-1', {
      agencyConfig: {
        heterogeneousProvider: null as any,
        savedHeterogeneousProviders: {
          'claude-code': { env: { FLAG: '1' }, type: 'claude-code' },
        },
      },
    });

    const saved =
      useAgentStore.getState().agentMap['agent-1']?.agencyConfig?.savedHeterogeneousProviders;
    expect(saved?.['claude-code']).toStrictEqual({ env: { FLAG: '1' }, type: 'claude-code' });
    // Untouched snapshots for other drivers remain intact locally.
    expect(saved?.codex).toStrictEqual({ env: { CODEX_FLAG: 'yes' }, type: 'codex' });
    // Only the patched driver snapshot is sent to the server, without resurrecting removed keys.
    const sentSaved = save.mock.calls[0][1].agencyConfig?.savedHeterogeneousProviders;
    expect(sentSaved).toStrictEqual({
      'claude-code': { env: { FLAG: '1' }, type: 'claude-code' },
    });
  });
});
