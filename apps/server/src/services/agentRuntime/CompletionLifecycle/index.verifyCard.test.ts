// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VerifyRunModel } from '@/database/models/verifyRun';

import { CompletionLifecycle } from '.';

const { createMessage, findOperation, findRun, findVerifyCard } = vi.hoisted(() => ({
  createMessage: vi.fn(),
  findOperation: vi.fn(),
  findRun: vi.fn(),
  findVerifyCard: vi.fn(),
}));

vi.mock('@/database/models/verifyRun', () => ({
  VerifyRunModel: vi.fn(function () {
    return { findByOperation: findRun };
  }),
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn(function () {
    return { findById: findOperation };
  }),
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn(function () {
    return { create: createMessage, findVerifyMessageByOperationId: findVerifyCard };
  }),
}));

const createVerifyMessage = (lifecycle: CompletionLifecycle) =>
  (lifecycle as any).createVerifyMessage('op-1', 'msg-final', 'user-1');

describe('CompletionLifecycle.createVerifyMessage', () => {
  beforeEach(() => {
    [createMessage, findOperation, findRun, findVerifyCard].forEach((m) => m.mockReset());
    findRun.mockResolvedValue({ plan: [{ id: 'c1' }] });
    findOperation.mockResolvedValue({ agentId: 'agt-1', id: 'op-1', topicId: 'tpc-1' });
    findVerifyCard.mockResolvedValue(undefined);
  });

  it('creates the delivery-checker card for a run with a plan', async () => {
    const run = await createVerifyMessage(new CompletionLifecycle({} as any, 'user-1'));

    expect(run).toMatchObject({ plan: [{ id: 'c1' }] });
    expect(findVerifyCard).toHaveBeenCalledWith('op-1', 'tpc-1');
    expect(createMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { verifyOperationId: 'op-1' },
        parentId: 'msg-final',
        role: 'verify',
        topicId: 'tpc-1',
      }),
    );
  });

  it('does not stack a second card when the completion is delivered again', async () => {
    // A heteroFinish the edge timed out is retried by the CLI up to 7 times;
    // each retry used to add one more card to the conversation.
    findVerifyCard.mockResolvedValue({ id: 'msg-card', role: 'verify' });

    const run = await createVerifyMessage(new CompletionLifecycle({} as any, 'user-1'));

    expect(run).toMatchObject({ plan: [{ id: 'c1' }] });
    expect(createMessage).not.toHaveBeenCalled();
  });

  it('returns null when the operation has no verify run or plan', async () => {
    findRun.mockResolvedValueOnce(undefined);

    await expect(
      createVerifyMessage(new CompletionLifecycle({} as any, 'user-1')),
    ).resolves.toBeNull();
    expect(findOperation).not.toHaveBeenCalled();

    findRun.mockResolvedValueOnce({ plan: [] });

    await expect(
      createVerifyMessage(new CompletionLifecycle({} as any, 'user-1')),
    ).resolves.toBeNull();
    expect(findOperation).not.toHaveBeenCalled();
  });

  it('reads the run in the lifecycle workspace scope so the scheduling skip matches it', async () => {
    vi.mocked(VerifyRunModel).mockClear();
    findRun.mockResolvedValueOnce(undefined);

    await expect(
      createVerifyMessage(new CompletionLifecycle({} as any, 'user-1', 'ws-1')),
    ).resolves.toBeNull();

    expect(VerifyRunModel).toHaveBeenCalledWith(expect.anything(), 'user-1', 'ws-1');
  });

  it('returns undefined when the lookup fails so scheduling can still re-read', async () => {
    findRun.mockRejectedValueOnce(new Error('db down'));

    await expect(
      createVerifyMessage(new CompletionLifecycle({} as any, 'user-1')),
    ).resolves.toBeUndefined();
  });
});
