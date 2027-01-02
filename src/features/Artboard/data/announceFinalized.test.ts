import { beforeEach, describe, expect, it, vi } from 'vitest';

import { announceFinalized } from './announceFinalized';

const mocks = vi.hoisted(() => ({ postToChannel: vi.fn(), sendMessage: vi.fn() }));

vi.mock('@/services/artboard', () => ({
  artboardService: { getConversation: vi.fn(), postToChannel: mocks.postToChannel },
}));
vi.mock('@/store/chat', () => ({
  useChatStore: {
    getState: () => ({
      activeAgentId: undefined,
      activeTopicId: undefined,
      sendMessage: mocks.sendMessage,
    }),
  },
}));
vi.mock('i18next', () => ({ t: (key: string) => key }));

const params = {
  acceptanceUrl: 'https://app.test/acceptance/acc_1',
  artboard: { id: 'art_1', title: '画板', topicId: 'tpc_1' },
  count: 2,
};

describe('announceFinalized', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('tells the Channel of a board made in a Channel run, wherever the board was finalized', async () => {
    mocks.postToChannel.mockResolvedValue({ posted: true });

    const { outgoing, status } = await announceFinalized(params);

    expect(status).toBe('channel');
    expect(mocks.postToChannel).toHaveBeenCalledWith(
      'art_1',
      outgoing.message,
      outgoing.requestKey,
    );
    expect(outgoing.message).toContain('https://app.test/acceptance/acc_1');
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('reports a failed Channel post so it can be sent again', async () => {
    mocks.postToChannel.mockRejectedValue(new Error('offline'));

    expect((await announceFinalized(params)).status).toBe('messageFailed');
  });
});
