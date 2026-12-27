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
});
