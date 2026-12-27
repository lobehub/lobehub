import { beforeEach, describe, expect, it, vi } from 'vitest';

const refreshCards = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useTopicCredentialRequests', () => ({
  refreshTopicCredentialRequests: refreshCards,
}));

const { refreshAfterNotify } = await import('./notifyUpdate');

describe('refreshAfterNotify', () => {
  beforeEach(() => {
    refreshCards.mockReset().mockResolvedValue(undefined);
  });

  it('refetches the messages, and the credential cards when a run posted one', async () => {
    const refreshMessages = vi.fn().mockResolvedValue(undefined);

    await refreshAfterNotify(
      { credentialRequest: true, messageId: 'msg_1' },
      'tpc_1',
      refreshMessages,
    );

    expect(refreshMessages).toHaveBeenCalledOnce();
    expect(refreshCards).toHaveBeenCalledWith('tpc_1');
  });

  it('leaves the cards alone for an ordinary `lh notify` message', async () => {
    const refreshMessages = vi.fn().mockResolvedValue(undefined);

    await refreshAfterNotify({ messageId: 'msg_1' }, 'tpc_1', refreshMessages);

    expect(refreshMessages).toHaveBeenCalledOnce();
    expect(refreshCards).not.toHaveBeenCalled();
  });
});
