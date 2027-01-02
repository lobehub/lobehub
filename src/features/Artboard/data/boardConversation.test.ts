import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sendToBoardConversation } from './boardConversation';

const mocks = vi.hoisted(() => ({
  getConversation: vi.fn(),
  postToChannel: vi.fn(),
  sendMessage: vi.fn(),
}));

vi.mock('@/services/artboard', () => ({
  artboardService: { getConversation: mocks.getConversation, postToChannel: mocks.postToChannel },
}));
vi.mock('@/store/chat', () => ({
  useChatStore: { getState: () => ({ sendMessage: mocks.sendMessage }) },
}));

const board = { id: 'art_1', topicId: 'tpc_1' };
const outgoing = { message: 'hi', requestKey: 'rk_1' };

describe('sendToBoardConversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getConversation.mockResolvedValue({ agentId: 'agt_1' });
    mocks.postToChannel.mockResolvedValue({ posted: false });
  });

  it('reports sent once the conversation accepts the message', async () => {
    mocks.sendMessage.mockImplementation(async ({ onMessageAccepted }) => onMessageAccepted());

    expect(await sendToBoardConversation(board, outgoing)).toBe('sent');
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ context: { agentId: 'agt_1', topicId: 'tpc_1' }, message: 'hi' }),
    );
  });

  it('posts to the Channel the board’s run answers in, and not to its private topic', async () => {
    mocks.postToChannel.mockResolvedValue({ posted: true });

    expect(await sendToBoardConversation(board, outgoing)).toBe('channel');
    expect(mocks.postToChannel).toHaveBeenCalledWith('art_1', 'hi', 'rk_1');
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('reports a failed Channel post as failed without falling back to the private topic', async () => {
    mocks.postToChannel.mockRejectedValue(new Error('offline'));

    expect(await sendToBoardConversation(board, outgoing)).toBe('messageFailed');
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('reports a failure when the send settles without the message being accepted', async () => {
    mocks.sendMessage.mockResolvedValue(undefined);

    expect(await sendToBoardConversation(board, outgoing)).toBe('messageFailed');
  });

  it('reports a board with no conversation', async () => {
    mocks.getConversation.mockResolvedValue(null);

    expect(await sendToBoardConversation(board, outgoing)).toBe('noConversation');
    expect(await sendToBoardConversation({ id: 'art_2', topicId: null }, outgoing)).toBe(
      'noConversation',
    );
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });
});
