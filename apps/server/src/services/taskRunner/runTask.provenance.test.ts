import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskModel } from '@/database/models/task';
import { TaskTopicModel } from '@/database/models/taskTopic';
import { AiAgentService } from '@/server/services/aiAgent';

import { TaskRunnerService } from './index';
import { readTaskRun } from './runProvenance';

const mocks = vi.hoisted(() => ({
  execAgent: vi.fn(),
  findById: vi.fn(),
  mergeMetadata: vi.fn(),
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
    return { mergeMetadata: mocks.mergeMetadata, findById: mocks.findById };
  }),
}));
vi.mock('@/database/models/brief', () => ({ BriefModel: vi.fn() }));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn().mockImplementation(function () {
    return { execAgent: mocks.execAgent, interruptTask: vi.fn() };
  }),
}));
vi.mock('@/server/services/taskLifecycle', () => ({ TaskLifecycleService: vi.fn() }));
vi.mock('./buildTaskPrompt', () => ({
  buildTaskPrompt: vi
    .fn()
    .mockResolvedValue({ acceptanceEnabled: false, fileIds: [], prompt: 'do it' }),
}));

describe('TaskRunnerService.runTask run provenance', () => {
  const db = { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db) } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    const task = {
      assigneeAgentId: 'agt_1',
      config: { model: 'm', provider: 'p' },
      id: 'task-1',
      identifier: 'T-1',
      status: 'backlog',
      totalTopics: 0,
    };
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
      mocks.findById.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ status: 'done' });
      await run();
      await expect(run()).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(mocks.findById.mock.calls[0][0]).toMatch(/^op_go_/);
      expect(mocks.findById.mock.calls[1]).toEqual(mocks.findById.mock.calls[0]);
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
});
