/** @vitest-environment happy-dom */
import { toast } from '@lobehub/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat';

import { createStore } from '../../index';

vi.mock('@/store/chat', () => ({ useChatStore: { getState: vi.fn(), setState: vi.fn() } }));

const failOperation = vi.fn();
const executeGatewayAgent = vi.fn();

const refused = (code: string, message: string) =>
  Object.assign(new Error(message), { data: { code } });

const openConversation = () => {
  const store = createStore({
    context: { agentId: 'agent-1', threadId: null, topicId: 'topic-1' },
  } as Parameters<typeof createStore>[0]);
  store.setState({
    displayMessages: [{ content: 'Hello', id: 'msg-1', role: 'user' }],
  } as Parameters<typeof store.setState>[0]);
  return store;
};

beforeEach(() => {
  vi.restoreAllMocks();
  failOperation.mockReset();
  vi.spyOn(toast, 'info').mockReturnValue({} as ReturnType<typeof toast.info>);
  vi.mocked(useChatStore.getState).mockReturnValue({
    dbMessagesMap: {},
    executeGatewayAgent,
    failOperation,
    isGatewayModeEnabled: () => true,
    messagesMap: {},
    operations: {},
    operationsByMessage: {},
    startOperation: () => ({ operationId: 'op-1' }),
    switchMessageBranch: vi.fn(),
    topicDataMap: {},
  } as unknown as ReturnType<typeof useChatStore.getState>);
});

describe('a retry the server refuses', () => {
  // The Channel was already retrying this reply: the page showed nothing at all.
  it('tells the person why, and settles the operation', async () => {
    executeGatewayAgent.mockRejectedValue(refused('CONFLICT', 'This reply is already running.'));

    await openConversation().getState().regenerateUserMessage('msg-1');

    expect(toast.info).toHaveBeenCalledWith('This reply is already running.');
    expect(failOperation).toHaveBeenCalledWith('op-1', expect.anything());
  });

  it('leaves every other failure to its caller', async () => {
    executeGatewayAgent.mockRejectedValue(refused('INTERNAL_SERVER_ERROR', 'boom'));

    await expect(openConversation().getState().regenerateUserMessage('msg-1')).rejects.toThrow(
      'boom',
    );
    expect(toast.info).not.toHaveBeenCalled();
  });
});
