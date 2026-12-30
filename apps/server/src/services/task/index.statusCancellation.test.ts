// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskService } from './index';

/**
 * Cancelling a task from inside its own run: leaving `running` interrupts every
 * running topic, which would abort the calling agent mid-tool-call, so the
 * cancellation is recorded and applied when that run ends.
 */
const mocks = vi.hoisted(() => ({
  cancelIfRunning: vi.fn(),
  findByTaskId: vi.fn(),
  findById: vi.fn(),
  interruptTask: vi.fn(),
  updateContext: vi.fn(),
  updateStatus: vi.fn(),
}));

vi.mock('@/business/server/task/onTaskSettled', () => ({ onTaskSettled: vi.fn() }));
vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/project', () => ({ ProjectModel: vi.fn() }));
vi.mock('@/database/models/topic', () => ({ TopicModel: vi.fn() }));
vi.mock('@/database/models/taskTopic', () => ({
  TaskTopicModel: vi.fn(function () {
    return { cancelIfRunning: mocks.cancelIfRunning, findByTaskId: mocks.findByTaskId };
  }),
}));
vi.mock('@/database/models/task', () => ({
  taskActivityActor: vi.fn(),
  TaskModel: vi.fn(function () {
    return {
      findById: mocks.findById,
      updateContext: mocks.updateContext,
      updateStatus: mocks.updateStatus,
    };
  }),
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn(function () {
    return { interruptTask: mocks.interruptTask };
  }),
}));
vi.mock('@/server/services/taskRunner', () => ({ TaskRunnerService: vi.fn() }));

const db = { transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)) };

describe('TaskService.updateStatus cancellation by the task own run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findById.mockResolvedValue({ id: 'task-self', status: 'running' });
    mocks.findByTaskId.mockResolvedValue([
      { operationId: 'op-self', status: 'running', topicId: 'topic-self' },
    ]);
  });

  it('records the request instead of interrupting the calling operation', async () => {
    const result = await new TaskService(db as any, 'user-1').updateStatus({
      id: 'task-self',
      operationId: 'op-self',
      status: 'canceled',
    });

    expect(result).toMatchObject({ cancellationDeferred: true });
    expect(mocks.updateContext).toHaveBeenCalledWith('task-self', {
      cancellation: { requestedByOperationId: 'op-self' },
    });
    expect(mocks.interruptTask).not.toHaveBeenCalled();
    expect(mocks.cancelIfRunning).not.toHaveBeenCalled();
    expect(mocks.updateStatus).not.toHaveBeenCalled();
  });

  it('stops the sibling topics now and leaves only the caller run for the lifecycle', async () => {
    mocks.findByTaskId.mockResolvedValue([
      { operationId: 'op-self', status: 'running', topicId: 'topic-self' },
      { operationId: 'op-sibling', status: 'running', topicId: 'topic-sibling' },
    ]);
    mocks.interruptTask.mockResolvedValue({ deviceCancellationConfirmed: true, success: true });

    await new TaskService(db as any, 'user-1').updateStatus({
      id: 'task-self',
      operationId: 'op-self',
      status: 'canceled',
    });

    expect(mocks.interruptTask).toHaveBeenCalledTimes(1);
    expect(mocks.interruptTask).toHaveBeenCalledWith({ operationId: 'op-sibling' });
    expect(mocks.cancelIfRunning).toHaveBeenCalledWith('task-self', 'topic-sibling');
    expect(mocks.cancelIfRunning).not.toHaveBeenCalledWith('task-self', 'topic-self');
    expect(mocks.updateContext).toHaveBeenCalledWith('task-self', {
      cancellation: { requestedByOperationId: 'op-self' },
    });
  });

  it('still interrupts the run when another operation cancels the task', async () => {
    mocks.interruptTask.mockResolvedValue({ deviceCancellationConfirmed: true, success: true });
    mocks.updateStatus.mockResolvedValue({ id: 'task-self', status: 'canceled' });

    await new TaskService(db as any, 'user-1').updateStatus({
      id: 'task-self',
      operationId: 'op-other',
      status: 'canceled',
    });

    expect(mocks.interruptTask).toHaveBeenCalledWith({ operationId: 'op-self' });
    expect(mocks.updateContext).not.toHaveBeenCalled();
  });
});
