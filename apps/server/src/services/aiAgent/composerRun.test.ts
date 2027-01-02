import { describe, expect, it, vi } from 'vitest';

import { startComposerRun } from './composerRun';

const resolveOwnableRun = vi.hoisted(() => vi.fn());

vi.mock('@/server/services/task/topicRun', () => ({
  TopicRunService: vi.fn().mockImplementation(function () {
    return { resolveOwnableRun };
  }),
}));
vi.mock('@/server/services/task/runHooks', () => ({ createTaskRunHooks: vi.fn() }));

const claimRunRetry = vi.hoisted(() => vi.fn());
const claimRunContinuation = vi.hoisted(() => vi.fn());

vi.mock('@/business/server/agent-run/runHandover', () => ({ claimRunContinuation, claimRunRetry }));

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
          commandId: 'send',
          ...(historyRev !== undefined && { historyRev }),
          prompt: 'hi',
        },
      );
      const params = execAgent.mock.calls[0][0];
      expect(params).toMatchObject({ commandId: 'send' });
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

describe('startComposerRun with something outside the topic waiting for the answer', () => {
  const hook = { id: 'outside', type: 'onComplete' as const, webhook: { url: '/done' } };
  const setup = (refused?: string) => {
    claimRunRetry.mockReset();
    claimRunContinuation.mockReset();
    const handover = {
      hooks: [hook],
      onOperationCreated: vi.fn(),
      onStartSettled: vi.fn().mockResolvedValue(refused && { refused }),
    };
    claimRunRetry.mockResolvedValue(handover);
    claimRunContinuation.mockResolvedValue(handover);
    const execAgent = vi.fn(async (params: any) => {
      await params.onOperationCreated?.('op-2');
      return { operationId: 'op-2', success: true };
    });
    const interruptTask = vi.fn().mockResolvedValue({ success: true });
    const start = (input: object) =>
      startComposerRun(
        { aiAgentService: { execAgent, interruptTask } as any, db: {} as any, userId: 'user-1' },
        { agentId: 'agt-1', appContext: { topicId: 'tpc-1' }, prompt: '', ...input },
      );
    return { execAgent, handover, interruptTask, start };
  };

  it('hands it the run a retried message starts', async () => {
    const { execAgent, handover, start } = setup();
    await start({ commandId: 'send', parentMessageId: 'msg-1' });

    expect(claimRunRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: 'send',
        parentMessageId: 'msg-1',
        topicId: 'tpc-1',
        userId: 'user-1',
      }),
    );
    expect(execAgent.mock.calls[0][0].hooks).toEqual([hook]);
    expect(handover.onOperationCreated).toHaveBeenCalledWith('op-2');
    expect(handover.onStartSettled).toHaveBeenCalledExactlyOnceWith({ success: true });
  });

  it('asks nobody for a new message, or a turn of a subtopic', async () => {
    const { execAgent, start } = setup();
    await start({});
    await start({
      appContext: { threadId: 'thd-1', topicId: 'tpc-1' },
      parentMessageId: 'msg-1',
    });

    expect(claimRunRetry).not.toHaveBeenCalled();
    expect(execAgent.mock.calls[0][0]).not.toHaveProperty('hooks');
  });

  it('starts nothing when the retry is refused', async () => {
    const { execAgent, start } = setup();
    claimRunRetry.mockRejectedValue(new Error('already running'));
    await expect(start({ parentMessageId: 'msg-1' })).rejects.toThrow('already running');
    expect(execAgent).not.toHaveBeenCalled();
  });

  it('reports a start that failed', async () => {
    const { execAgent, handover, start } = setup();
    execAgent.mockRejectedValue(new Error('no device'));
    await expect(start({ parentMessageId: 'msg-1' })).rejects.toThrow('no device');
    expect(handover.onStartSettled).toHaveBeenCalledExactlyOnceWith({ success: false });
  });

  it('stops a run nothing waits for any more', async () => {
    const { interruptTask, start } = setup('It was stopped.');
    await expect(start({ parentMessageId: 'msg-1' })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'It was stopped.',
    });
    expect(interruptTask).toHaveBeenCalledWith({ operationId: 'op-2' });
  });

  it.each([
    ['did not stop', { success: false }],
    ['may still work on its device', { deviceCancellationConfirmed: false, success: true }],
  ])('does not call such a run stopped when it %s', async (_, stop) => {
    const { interruptTask, start } = setup('It was stopped.');
    interruptTask.mockResolvedValue(stop);
    await expect(start({ parentMessageId: 'msg-1' })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
      message: expect.stringContaining('could not be confirmed'),
    });
  });

  it('follows the run an approval continues', async () => {
    const { start } = setup();
    await start({
      parentMessageId: 'msg-2',
      replacesOperationId: 'op-1',
      resumeApproval: { decision: 'approved', parentMessageId: 'msg-2', toolCallId: 'call' },
    });
    expect(claimRunRetry).not.toHaveBeenCalled();
    expect(claimRunContinuation).toHaveBeenCalledWith(
      expect.objectContaining({ sourceOperationId: 'op-1', topicId: 'tpc-1' }),
    );
  });
});
