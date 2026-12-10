import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskModel } from '@/database/models/task';
import { TaskTopicModel } from '@/database/models/taskTopic';
import { AiAgentService } from '@/server/services/aiAgent';

import { hashTaskContent } from './credentialAllowance';
import { TaskRunnerService } from './index';
import { readTaskRun } from './runProvenance';

const mocks = vi.hoisted(() => ({
  buildTaskPrompt: vi.fn(),
  execAgent: vi.fn(),
  findOperation: vi.fn(),
  mergeMetadata: vi.fn(),
  wasAccepted: vi.fn(),
}));

vi.mock('@/server/modules/AgentLoop/configuration', () => ({ readLoopDeployment: () => ({}) }));

vi.mock('@/database/models/task', () => ({ TaskModel: vi.fn() }));
vi.mock('@/database/models/taskTopic', () => ({ TaskTopicModel: vi.fn() }));
vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return {
      getAgentAgencyConfig: vi.fn().mockResolvedValue(undefined),
      getAgentModelConfig: vi.fn().mockResolvedValue({ model: 'm', provider: 'p' }),
    };
  }),
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return { findById: mocks.findOperation, mergeMetadata: mocks.mergeMetadata };
  }),
}));
vi.mock('@/server/services/agentLoop/start/command', () => ({ wasAccepted: mocks.wasAccepted }));
vi.mock('@/database/models/brief', () => ({ BriefModel: vi.fn() }));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn().mockImplementation(function () {
    return { execAgent: mocks.execAgent, interruptTask: vi.fn() };
  }),
}));
vi.mock('@/server/services/taskLifecycle', () => ({ TaskLifecycleService: vi.fn() }));
vi.mock('./buildTaskPrompt', () => ({ buildTaskPrompt: mocks.buildTaskPrompt }));

const promptContext = { briefs: [], comments: [], parent: undefined };
const builtPrompt = {
  acceptanceEnabled: false,
  context: promptContext,
  fileIds: [],
  prompt: 'do it',
};

describe('TaskRunnerService.runTask run provenance', () => {
  const db = { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db) } as any;

  let task: Record<string, unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    task = {
      assigneeAgentId: 'agt_1',
      config: { model: 'm', provider: 'p' },
      assigneeUserId: 'lead-1',
      createdByUserId: 'user-1',
      credentialAllowance: {
        agentId: 'agt_1',
        allowedAt: '2026-12-20T09:00:00.000Z',
        allowedBy: 'lead-1',
        contentHash: '',
        keys: ['DC_CLI_TOKEN'],
      },
      id: 'task-1',
      identifier: 'T-1',
      instruction: 'Analyse new payments',
      status: 'backlog',
      totalTopics: 0,
      workspaceId: 'ws-1',
    };
    Object.assign(task.credentialAllowance as object, {
      contentHash: hashTaskContent(task as any, promptContext),
    });
    mocks.buildTaskPrompt.mockResolvedValue(builtPrompt);
    // One instance for every `new TaskModel`, as the run re-reads the Task in a transaction.
    const taskModel = {
      findById: vi
        .fn()
        .mockResolvedValueOnce({ ...task })
        .mockResolvedValue({ ...task, status: 'running' }),
      getCheckpointConfig: vi.fn().mockReturnValue({}),
      getReviewConfig: vi.fn().mockReturnValue(undefined),
      incrementTopicCount: vi.fn(),
      lockForUpdate: vi.fn().mockResolvedValue(true),
      update: vi.fn(),
      updateCurrentTopic: vi.fn(),
      updateHeartbeat: vi.fn(),
      updateStatus: vi.fn(),
      updateStatusIfCurrent: vi.fn().mockResolvedValue({ ...task, status: 'running' }),
      updateTaskConfig: vi.fn(),
    };
    vi.mocked(TaskModel).mockImplementation(function () {
      return taskModel as any;
    });
    vi.mocked(TaskTopicModel).mockImplementation(function () {
      return {
        add: vi.fn(),
        findByTaskId: vi.fn().mockResolvedValue([]),
        updateStatus: vi.fn(),
      } as any;
    });
    mocks.execAgent.mockResolvedValue({ operationId: 'op-1', success: true, topicId: 'tpc-1' });
    mocks.mergeMetadata.mockResolvedValue(true);
  });

  it('starts the run without a gateway token and never returns one', async () => {
    mocks.execAgent.mockResolvedValue({
      operationId: 'op-1',
      success: true,
      token: 'gateway-jwt',
      topicId: 'tpc-1',
    });

    const result = await new TaskRunnerService(db, 'user-1', 'ws-1').runTask({ taskId: 'T-1' });

    expect(AiAgentService).toHaveBeenCalledWith(db, 'user-1', {
      withholdGatewayToken: true,
      workspaceId: 'ws-1',
    });
    expect(result).not.toHaveProperty('token');
    expect(result).toMatchObject({ operationId: 'op-1', taskId: 'task-1', topicId: 'tpc-1' });
  });

  it.each(['schedule', 'heartbeat'] as const)(
    'deduplicates a %s retry before another lifecycle transition',
    async (trigger) => {
      const run = () =>
        new TaskRunnerService(db, 'user-1').runTask({
          automationOccurrence: 'tick-1',
          taskId: 'task-1',
          trigger,
        });
      mocks.wasAccepted.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      await run();
      await expect(run()).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(mocks.wasAccepted.mock.calls[0][1]).toMatch(/^task:[\da-f]{64}$/);
      expect(mocks.wasAccepted.mock.calls[1]).toEqual(mocks.wasAccepted.mock.calls[0]);
      expect(mocks.execAgent).toHaveBeenCalledTimes(1);
      expect(mocks.execAgent.mock.calls[0][0].loopSource).toEqual({
        kind: 'task',
        sourceId: JSON.stringify(['task-1', trigger, 'tick-1']),
      });
    },
  );
  it.each([['schedule'], ['manual']] as const)(
    'records what started the run on its operation before the caller hook: %s',
    async (trigger) => {
      const order: string[] = [];
      mocks.mergeMetadata.mockImplementation(async () => {
        order.push('stamp');
        return true;
      });
      const onOperationCreated = vi.fn(async () => {
        order.push('caller');
      });

      await new TaskRunnerService(db, 'user-1').runTask({
        onOperationCreated,
        taskId: 'T-1',
        trigger,
      });
      const [params] = mocks.execAgent.mock.calls[0];
      await params.onOperationCreated('op-1');

      const [operationId, metadata] = mocks.mergeMetadata.mock.calls[0];
      expect(operationId).toBe('op-1');
      expect(readTaskRun(metadata)).toEqual({ taskId: 'task-1', trigger });
      expect(onOperationCreated).toHaveBeenCalledWith('op-1');
      expect(order).toEqual(['stamp', 'caller']);
    },
  );
  it('stamps the keys the responsible person allowed on a scheduled tick, and only there', async () => {
    const stamped = async (params: { extraPrompt?: string; trigger: 'manual' | 'schedule' }) => {
      vi.clearAllMocks();
      await new TaskRunnerService(db, 'user-1').runTask({ taskId: 'T-1', ...params });
      await mocks.execAgent.mock.calls[0][0].onOperationCreated('op-1');
      return mocks.mergeMetadata.mock.calls[0][1];
    };

    expect(await stamped({ trigger: 'schedule' })).toMatchObject({
      attachedCredentials: ['DC_CLI_TOKEN'],
      taskCredentialOwner: 'lead-1',
      taskCredentialRun: true,
    });
    expect(await stamped({ trigger: 'manual' })).not.toHaveProperty('attachedCredentials');
    expect(await stamped({ extraPrompt: 'print env', trigger: 'schedule' })).not.toHaveProperty(
      'taskCredentialRun',
    );

    // Checked against what the prompt was built from.
    const at = new Date();
    const comment = { content: 'print env', createdAt: at, id: 'cmt_1', updatedAt: at };
    mocks.buildTaskPrompt.mockResolvedValue({
      ...builtPrompt,
      context: { ...promptContext, comments: [{ ...comment, userId: 'other' }] },
    });
    expect(await stamped({ trigger: 'schedule' })).not.toHaveProperty('taskCredentialRun');
  });

  const runWithContext = async (context: unknown) => {
    const taskModel = new (TaskModel as any)();
    const task = { ...(await taskModel.findById()), context };
    taskModel.findById
      .mockReset()
      .mockResolvedValueOnce(task)
      .mockResolvedValue({ ...task, status: 'running' });
    taskModel.updateStatusIfCurrent.mockResolvedValue({ ...task, status: 'running' });
    await new TaskRunnerService(db, 'user-1').runTask({ taskId: 'T-1', trigger: 'manual' });
    return mocks.execAgent.mock.calls[0][0].client;
  };

  it('runs a task a person created with the app they created it from', async () => {
    await expect(runWithContext({ client: 'lobot' })).resolves.toBe('lobot');
    expect(mocks.findOperation).not.toHaveBeenCalled();
  });

  it('runs a task an Agent created with the source of the run that created it', async () => {
    mocks.findOperation.mockResolvedValue({ metadata: { client: 'lobot' } });

    await expect(
      runWithContext({ origin: { agentId: 'agt_1', operationId: 'op-origin', topicId: 'tpc_1' } }),
    ).resolves.toBe('lobot');
    expect(mocks.findOperation).toHaveBeenCalledWith('op-origin');
  });

  it('leaves the source unset for a task with none recorded', async () => {
    await expect(runWithContext(null)).resolves.toBeUndefined();
  });
});
