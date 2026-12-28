import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';

import { useChatStore } from '../../../../store';
import { resetTestEnvironment } from './helpers';

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: { interruptTask: vi.fn(), refreshGatewayToken: vi.fn() },
}));
vi.mock('@/services/shareChat', () => ({
  shareChatService: { execAgentTask: vi.fn(), refreshGatewayToken: vi.fn() },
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
  const reconnect = (agentShareId?: string) =>
    useChatStore.getState().reconnectToGatewayOperation({
      agentId: 'agent',
      agentShareId,
      assistantMessageId: 'reply',
      engine: 'go-v1',
      operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      topicId: 'topic',
    });
  const tickets = () => [
    ...vi.mocked(aiAgentService.refreshGatewayToken).mock.calls,
    ...vi.mocked(shareChatService.refreshGatewayToken).mock.calls,
  ];

  it.each([undefined, 'share-1'])(
    'is left alone where Go is not deployed (share: %s)',
    async (agentShareId) => {
      deploy(previous);
      await reconnect(agentShareId);
      expect(tickets()).toEqual([]);
      expect(useChatStore.getState().operations).toEqual({});
    },
  );

  it.each([undefined, 'share-1'])('is followed where Go is (share: %s)', async (agentShareId) => {
    deploy(both);
    const gone = { data: { code: 'NOT_FOUND' } };
    vi.mocked(aiAgentService.refreshGatewayToken).mockRejectedValue(gone);
    vi.mocked(shareChatService.refreshGatewayToken).mockRejectedValue(gone);
    await reconnect(agentShareId);
    expect(tickets()).toHaveLength(1);
  });
});

describe('a send of a share visitor', () => {
  const send = async () => {
    vi.mocked(shareChatService.execAgentTask).mockRejectedValue(new Error('stop here'));
    await expect(
      useChatStore.getState().executeGatewayAgent({
        clientIds: { userMessageId: 'question' } as never,
        context: { agentId: 'agent', agentShareId: 'share-1', topicId: 'topic' },
        message: 'hello',
      }),
    ).rejects.toThrow('stop here');
    return vi.mocked(shareChatService.execAgentTask).mock.calls[0][0];
  };

  it('is the request of the previous engine where Go is not deployed', async () => {
    deploy(previous);
    const request = await send();
    expect(request).not.toHaveProperty('commandId');
    expect(request).not.toHaveProperty('clientCapabilities');
  });

  it('can be answered by Go where it is', async () => {
    deploy(both);
    expect(await send()).toMatchObject({
      clientCapabilities: ['go-v1'],
      commandId: 'question',
    });
  });
});
