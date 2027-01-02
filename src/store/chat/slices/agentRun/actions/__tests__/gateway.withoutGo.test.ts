import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { aiAgentService } from '@/services/aiAgent';

import { useChatStore } from '../../../../store';
import { resetTestEnvironment } from './helpers';

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: { interruptTask: vi.fn(), refreshGatewayToken: vi.fn() },
}));
const previous = { agentGatewayUrl: 'https://gateway.example', enableGatewayMode: true };
const both = { ...previous, goAgentGatewayUrl: 'https://go.example' };
const deploy = (config: object) =>
  vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(config as never);

beforeEach(() => {
  resetTestEnvironment();
  vi.clearAllMocks();
});
afterEach(() => vi.restoreAllMocks());

describe('a run of Go that a topic still names', () => {
  const reconnect = () =>
    useChatStore.getState().reconnectToGatewayOperation({
      agentId: 'agent',
      assistantMessageId: 'reply',
      engine: 'go-v1',
      operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      topicId: 'topic',
    });
  const tickets = () => vi.mocked(aiAgentService.refreshGatewayToken).mock.calls;

  it('is left alone where Go is not deployed', async () => {
    deploy(previous);
    await reconnect();
    expect(tickets()).toEqual([]);
    expect(useChatStore.getState().operations).toEqual({});
  });

  it('is followed where Go is', async () => {
    deploy(both);
    const gone = { data: { code: 'NOT_FOUND' } };
    vi.mocked(aiAgentService.refreshGatewayToken).mockRejectedValue(gone);
    await reconnect();
    expect(tickets()).toHaveLength(1);
  });
});
