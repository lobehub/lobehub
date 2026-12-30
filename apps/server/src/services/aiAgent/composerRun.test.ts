import { describe, expect, it, vi } from 'vitest';

import { startComposerRun } from './composerRun';

const resolveOwnableRun = vi.hoisted(() => vi.fn());

vi.mock('@/server/services/task/topicRun', () => ({
  TopicRunService: vi.fn().mockImplementation(function () {
    return { resolveOwnableRun };
  }),
}));
vi.mock('@/server/services/task/runHooks', () => ({ createTaskRunHooks: vi.fn() }));

const findTopicById = vi.hoisted(() => vi.fn());

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return { findById: findTopicById };
  }),
}));

const run = (supersedeLiveRun?: boolean, replacesOperationId?: string) => {
  const execAgent = vi.fn().mockResolvedValue({ operationId: 'op-2' });
  return startComposerRun(
    {
      aiAgentService: {
        execAgent,
        interruptTask: vi.fn(),
        isOperationInterrupted: vi.fn().mockResolvedValue(true),
      } as any,
      db: {} as any,
      supersedeLiveRun,
      userId: 'user-1',
    },
    { agentId: 'agt-1', appContext: { topicId: 'tpc-1' }, prompt: 'hi', replacesOperationId },
  ).then(() => execAgent.mock.calls[0][0]);
};

describe('startComposerRun', () => {
  it.each([0, 2, undefined])(
    'keeps a supplied history revision paired with its command (%s)',
    async (historyRev) => {
      const execAgent = vi.fn().mockResolvedValue({ operationId: 'op-2' });
      await startComposerRun(
        { aiAgentService: { execAgent } as any, db: {} as any, userId: 'user-1' },
        {
          agentId: 'agt-1',
          appContext: { topicId: 'tpc-1' },
          clientCapabilities: ['go-v1'],
          commandId: 'send',
          ...(historyRev !== undefined && { historyRev }),
          prompt: 'hi',
        },
      );
      const params = execAgent.mock.calls[0][0];
      expect(params).toMatchObject({ clientCapabilities: ['go-v1'], commandId: 'send' });
      if (historyRev === undefined) expect(params).not.toHaveProperty('historyRev');
      else expect(params).toHaveProperty('historyRev', historyRev);
    },
  );
  it.each([60, undefined])('passes the limits of the run on (%s)', async (limit) => {
    const execAgent = vi.fn().mockResolvedValue({ operationId: 'op-2' });
    await startComposerRun(
      { aiAgentService: { execAgent } as any, db: {} as any, userId: 'user-1' },
      { agentId: 'agt-1', maxLlmCalls: limit, maxSteps: limit, prompt: 'hi' },
    );
    const params = execAgent.mock.calls[0][0];
    for (const name of ['maxLlmCalls', 'maxSteps'])
      if (limit === undefined) expect(params).not.toHaveProperty(name);
      else expect(params).toHaveProperty(name, limit);
  });

  const runWithModel = async (topicExists: boolean) => {
    findTopicById.mockResolvedValue(topicExists ? { id: 'tpc-new' } : undefined);
    const execAgent = vi.fn().mockResolvedValue({ operationId: 'op-2' });
    await startComposerRun(
      { aiAgentService: { execAgent } as any, db: {} as any, userId: 'user-1' },
      {
        agentId: 'agt-1',
        appContext: { topicId: 'tpc-new' },
        model: 'gemini-4-argon',
        prompt: 'hi',
        provider: 'lobehub',
      },
    );
    return execAgent.mock.calls[0][0];
  };

  it('runs on the model the composer sends for a new topic', async () => {
    expect(await runWithModel(false)).toMatchObject({
      model: 'gemini-4-argon',
      provider: 'lobehub',
    });
  });

  it('ignores a sent model on an existing topic, which runs on its own pin', async () => {
    const params = await runWithModel(true);

    expect(params.model).toBeUndefined();
    expect(params.provider).toBeUndefined();
  });

  it('starts like a person at the composer by default, taking the topic over', async () => {
    await expect(run()).resolves.toMatchObject({ interactiveStart: true });
  });

  it('waits on the topic instead of interrupting its run when told not to supersede', async () => {
    await expect(run(false)).resolves.toMatchObject({ interactiveStart: false });
  });

  it('tells the Task side which run the send replaces, so it can take the run over', async () => {
    // A follow-up within seconds of the last reply supersedes a run that is
    // still `running`; without this the Task never hands the run over.
    resolveOwnableRun.mockClear().mockResolvedValue(undefined);

    await run(undefined, 'op-1');
    expect(resolveOwnableRun).toHaveBeenCalledWith('tpc-1', {
      isStopRequested: expect.any(Function),
      replacesOperationId: 'op-1',
      supersedeLiveRun: true,
      threadId: undefined,
    });
    // The interrupt state comes from the runtime the send runs on.
    const [, send] = resolveOwnableRun.mock.calls[0];
    await expect(send.isStopRequested('op-1')).resolves.toBe(true);

    await run(false);
    expect(resolveOwnableRun).toHaveBeenLastCalledWith('tpc-1', {
      isStopRequested: expect.any(Function),
      replacesOperationId: undefined,
      supersedeLiveRun: false,
      threadId: undefined,
    });
  });
});
