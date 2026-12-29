import { afterEach, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat/store';

import { GatewayActionImpl } from './gateway';

vi.mock('@/services/aiAgent', () => ({ aiAgentService: { refreshGatewayToken: vi.fn() } }));
vi.mock('@/services/topic', () => ({ topicService: { settleRunningOperation: vi.fn() } }));
afterEach(() => {
  vi.unstubAllGlobals();
});
it('reads the Go thread after a silent end even while another operation owns the topic', async () => {
  const view = vi.fn().mockResolvedValue({ operationId: 'thread-op', status: 'parked' });
  const state = {
    activeAgentId: 'agent-1',
    activeTopicId: 'topic-1',
    messagesMap: {},
    operations: {},
    operationsByContext: {},
    queuedMessages: {},
    gatewayConnections: {} as Record<string, unknown>,
    topicDataMap: {
      'agent_agent-1': {
        items: [{ id: 'topic-1', metadata: { runningOperation: { operationId: 'main' } } }],
      },
    },
    associateMessageWithOperation: vi.fn(),
    onOperationCancel: vi.fn(),
    completeOperation: vi.fn(),
    startOperation: vi.fn(() => ({ operationId: 'local' })),
    connectToGateway: vi.fn(),
  };
  vi.stubGlobal('window', {
    global_serverConfigStore: {
      getState: () => ({ serverConfig: { goAgentGatewayUrl: 'https://go.test' } }),
    },
  });
  vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValueOnce({
    engine: 'go-v1',
    token: 'fresh-token',
    operationId: 'thread-op',
  });
  const action = new GatewayActionImpl(vi.fn(), () => state as unknown as ChatStore, undefined);
  await action.reconnectToGatewayOperation({
    agentId: 'agent-1',
    assistantMessageId: 'ast-1',
    threadId: 'branch',
    topicId: 'topic-1',
    operationId: 'thread-op',
    engine: 'go-v1',
    turnId: 'thread-op',
    generation: 2,
  });
  expect(state.startOperation).toHaveBeenCalledWith(
    expect.objectContaining({
      context: expect.objectContaining({ threadId: 'branch', scope: 'thread' }),
    }),
  );
  expect(state.connectToGateway).toHaveBeenCalledOnce();
  state.gatewayConnections['thread-op'] = { getTurn: () => ({ client: { view } }) };
  const session = state.connectToGateway.mock.calls[0][0];
  expect(session.threadId).toBe('branch');
  await expect(session.onSilentEnd()).resolves.toBe(false);
  expect(view).toHaveBeenCalledWith('thread-op');
  view.mockResolvedValueOnce({ operationId: 'thread-op', status: 'done' });
  await expect(session.onSilentEnd()).resolves.toBe(true);
  view.mockRejectedValueOnce(new Error('offline'));
  await expect(session.onSilentEnd()).resolves.toBe(false);
  vi.mocked(topicService.settleRunningOperation).mockClear();
  session.onSessionComplete({ terminalReceived: false });
  expect(state.completeOperation).toHaveBeenCalledWith('local');
  expect(topicService.settleRunningOperation).not.toHaveBeenCalled();
});
