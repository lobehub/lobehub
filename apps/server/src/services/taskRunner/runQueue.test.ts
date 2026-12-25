// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireTaskRunSlot } from '@/business/server/agent-run/taskRunConcurrency';
import { TaskModel } from '@/database/models/task';
import { TaskTopicModel } from '@/database/models/taskTopic';
import { releaseAgentRunSlot } from '@/server/services/agentRuntime/runSlots';

import { TaskRunnerService } from './index';
import { TaskRunSlotUnavailableError } from './runSlot';

const mocks = vi.hoisted(() => ({
  execAgent: vi.fn(),
  getAgentAgencyConfig: vi.fn(),
  scheduleRunQueueDrain: vi.fn(),
}));

vi.mock('@/business/server/agent-run/taskRunConcurrency', () => ({ acquireTaskRunSlot: vi.fn() }));
vi.mock('@/server/services/agentRuntime/runSlots', () => ({ releaseAgentRunSlot: vi.fn() }));
vi.mock('@/server/services/taskScheduler', () => ({
  createTaskSchedulerModule: () => ({ scheduleRunQueueDrain: mocks.scheduleRunQueueDrain }),
}));
vi.mock('@/database/models/task', () => ({ TaskModel: vi.fn() }));
vi.mock('@/database/models/taskTopic', () => ({ TaskTopicModel: vi.fn() }));
vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return { getAgentAgencyConfig: mocks.getAgentAgencyConfig, getAgentModelConfig: vi.fn() };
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
  buildTaskPrompt: vi.fn().mockResolvedValue({
    acceptanceEnabled: false,
    fileIds: [],
    prompt: 'do it',
  }),
}));

const task = {
  assigneeAgentId: 'agt_worker',
  config: { model: 'm', provider: 'p' },
  id: 'task-1',
  identifier: 'T-1',
  status: 'backlog',
  totalTopics: 0,
};
let taskModel: Record<string, ReturnType<typeof vi.fn>>;
const db = { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db) } as any;

/** What the runner reads: the task as it was, then `running` once the run is claimed. */
const readsTask = (overrides: Record<string, unknown> = {}) =>
  taskModel.findById.mockReset().mockImplementation(async () => ({
    ...task,
    ...overrides,
    ...(taskModel.updateStatusIfCurrent.mock.calls.length > 0 && { status: 'running' }),
  }));

const runner = (workspaceId?: string) => new TaskRunnerService(db, 'user-1', workspaceId);

beforeEach(() => {
  vi.clearAllMocks();
  taskModel = {
    clearQueuedRun: vi.fn(),
    findById: vi.fn(),
    getCheckpointConfig: vi.fn().mockReturnValue({}),
    getReviewConfig: vi.fn().mockReturnValue(undefined),
    getUnlockedTasksForMany: vi.fn().mockResolvedValue([]),
    incrementTopicCount: vi.fn(),
    lockForUpdate: vi.fn().mockResolvedValue(true),
    queueRun: vi.fn().mockResolvedValue({ ...task }),
    update: vi.fn(),
    updateCurrentTopic: vi.fn(),
    updateHeartbeat: vi.fn().mockResolvedValue(undefined),
    updateStatus: vi.fn(),
    updateStatusIfCurrent: vi.fn().mockResolvedValue({ ...task, status: 'running' }),
  };
  readsTask();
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
  mocks.execAgent.mockResolvedValue({ operationId: 'op-new', success: true, topicId: 'tpc-new' });
  mocks.getAgentAgencyConfig.mockResolvedValue(undefined);
  mocks.scheduleRunQueueDrain.mockReset();
  vi.mocked(acquireTaskRunSlot).mockResolvedValue({ acquired: true, held: true });
});

describe('the slot of a task run', () => {
  it('starts the run with the slot it took', async () => {
    await runner().runTask({ taskId: 'T-1' });

    const { holderId } = vi.mocked(acquireTaskRunSlot).mock.calls[0][0];
    expect(holderId).toMatch(/^task:/);
    expect(mocks.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({ runSlotHolderId: holderId, trigger: 'task' }),
    );
  });

  it('refuses the run before the task changes when every slot is taken', async () => {
    vi.mocked(acquireTaskRunSlot).mockResolvedValue({ acquired: false, held: false });

    await expect(runner().runTask({ taskId: 'T-1' })).rejects.toBeInstanceOf(
      TaskRunSlotUnavailableError,
    );
    expect(taskModel.updateStatusIfCurrent).not.toHaveBeenCalled();
    expect(taskModel.update).not.toHaveBeenCalled();
    expect(mocks.execAgent).not.toHaveBeenCalled();
  });

  it('gives the slot back when the run does not start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.execAgent.mockRejectedValue(new Error('no model'));

    await expect(runner().runTask({ taskId: 'T-1' })).rejects.toThrow();

    expect(releaseAgentRunSlot).toHaveBeenCalledWith(
      { userId: 'user-1', workspaceId: undefined },
      vi.mocked(acquireTaskRunSlot).mock.calls[0][0].holderId,
    );
  });

  it('counts an external agent in a workspace only', async () => {
    mocks.getAgentAgencyConfig.mockResolvedValue({ heterogeneousProvider: { type: 'codex' } });

    await runner().runTask({ taskId: 'T-1' });
    expect(acquireTaskRunSlot).not.toHaveBeenCalled();

    taskModel.updateStatusIfCurrent.mockClear();
    await runner('ws-1').runTask({ taskId: 'T-1' });
    expect(acquireTaskRunSlot).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-1' }),
    );
  });

  it('keeps the waiting run on the task until its start is recorded', async () => {
    const queuedRun = { id: 'run-1', queuedAt: '2026-12-25T00:00:00.000Z', status: 'backlog' };
    readsTask({ context: { queuedRun } });
    mocks.execAgent.mockImplementation(async () => {
      expect(taskModel.clearQueuedRun).not.toHaveBeenCalled();
      return { operationId: 'op-new', success: true, topicId: 'tpc-new' };
    });

    await runner().runTask({ taskId: 'T-1' });

    expect(taskModel.clearQueuedRun).toHaveBeenCalledWith('task-1', 'run-1');
  });

  it('does not start a waiting run a second time while its start is not recorded yet', async () => {
    // Claimed by another caller, which has not created the topic of its run.
    readsTask({ context: { queuedRun: { id: 'run-1', status: 'backlog' } }, status: 'running' });

    await expect(runner().runOrQueueTask({ taskId: 'T-1' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(acquireTaskRunSlot).not.toHaveBeenCalled();
    expect(mocks.execAgent).not.toHaveBeenCalled();
  });

  it('does not try a waiting run once more after its start failed', async () => {
    const queuedRun = { id: 'run-1', queuedAt: '2026-12-25T00:00:00.000Z', status: 'backlog' };
    readsTask({ context: { queuedRun } });
    mocks.execAgent.mockRejectedValue(new Error('no model'));

    await expect(runner().runTask({ taskId: 'T-1' })).rejects.toThrow('no model');

    expect(taskModel.clearQueuedRun).toHaveBeenCalledWith('task-1', 'run-1');
  });
});

describe('runOrQueueTask', () => {
  beforeEach(() => {
    vi.mocked(acquireTaskRunSlot).mockResolvedValue({ acquired: false, held: false });
  });

  it('leaves the run waiting on the task and has the queue looked at', async () => {
    await expect(
      runner('ws-1').runOrQueueTask({ extraPrompt: 'go', taskId: 'T-1' }),
    ).resolves.toMatchObject({ queued: true, taskId: 'task-1', taskIdentifier: 'T-1' });

    expect(taskModel.queueRun).toHaveBeenCalledWith(
      'task-1',
      { queuedRunId: undefined, status: 'backlog' },
      expect.objectContaining({
        extraPrompt: 'go',
        status: 'backlog',
        trigger: 'manual',
        userId: 'user-1',
      }),
    );
    expect(mocks.scheduleRunQueueDrain).toHaveBeenCalledWith({
      delay: 30,
      userId: 'user-1',
      workspaceId: 'ws-1',
    });
  });

  const personsRun = {
    extraPrompt: 'mine',
    id: 'run-1',
    queuedAt: '2026-12-25T00:00:00.000Z',
    status: 'backlog',
    trigger: 'manual',
  };

  it('keeps the place of a waiting run whose request a person changes', async () => {
    readsTask({ context: { queuedRun: personsRun } });

    await runner().runOrQueueTask({ extraPrompt: 'other', taskId: 'T-1' });

    expect(taskModel.queueRun).toHaveBeenCalledWith(
      'task-1',
      { queuedRunId: 'run-1', status: 'backlog' },
      expect.objectContaining({ extraPrompt: 'other', queuedAt: personsRun.queuedAt }),
    );
    expect(taskModel.queueRun.mock.calls[0][2].id).not.toBe('run-1');
  });

  it.each([
    ['an automation tick', { trigger: 'schedule' as const }],
    ['a plain start', {}],
  ])('does not let %s use up what a person asked for, even with a slot free', async (_, start) => {
    vi.mocked(acquireTaskRunSlot).mockResolvedValue({ acquired: true, held: true });
    readsTask({ context: { queuedRun: personsRun } });

    await expect(runner().runOrQueueTask({ taskId: 'T-1', ...start })).resolves.toMatchObject({
      queued: true,
      queuedAt: personsRun.queuedAt,
    });
    expect(mocks.execAgent).not.toHaveBeenCalled();
    expect(taskModel.queueRun).not.toHaveBeenCalled();
    expect(mocks.scheduleRunQueueDrain).toHaveBeenCalledWith(expect.objectContaining({ delay: 0 }));
  });

  it('leaves the entry alone when the queue finds no slot for it yet', async () => {
    readsTask({ context: { queuedRun: personsRun } });

    await expect(
      runner().runOrQueueTask({ extraPrompt: 'mine', queuedRunId: 'run-1', taskId: 'T-1' }),
    ).resolves.toMatchObject({ queued: true });
    expect(taskModel.queueRun).not.toHaveBeenCalled();
  });

  it.each([
    ['withdrawn', undefined],
    ['replaced', { ...personsRun, id: 'run-2' }],
  ])('does not start a waiting run that was %s since the queue read it', async (_, queuedRun) => {
    vi.mocked(acquireTaskRunSlot).mockResolvedValue({ acquired: true, held: true });
    readsTask({ context: { queuedRun } });

    await expect(
      runner().runOrQueueTask({ queuedRunId: 'run-1', taskId: 'T-1' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(mocks.execAgent).not.toHaveBeenCalled();
  });

  it('never takes back a task somebody else is starting', async () => {
    // Read as waiting; by the time no slot is found, another start has claimed it.
    readsTask({ startedAt: new Date(), status: 'running' });

    await expect(runner().runOrQueueTask({ taskId: 'T-1' })).rejects.toBeInstanceOf(
      TaskRunSlotUnavailableError,
    );
    expect(taskModel.queueRun).not.toHaveBeenCalled();
  });

  it('refuses to queue a continued topic while another topic of the task runs', async () => {
    readsTask({ status: 'running' });
    vi.mocked(TaskTopicModel).mockImplementation(function () {
      return { findByTaskId: async () => [{ status: 'running', topicId: 'tpc-live' }] } as any;
    });

    await expect(
      runner().runOrQueueTask({ continueTopicId: 'tpc-old', taskId: 'T-1' }),
    ).rejects.toBeInstanceOf(TaskRunSlotUnavailableError);
    expect(taskModel.queueRun).not.toHaveBeenCalled();
  });

  it('lets a schedule tick join the tick already waiting', async () => {
    const queuedRun = { ...personsRun, status: 'scheduled', trigger: 'schedule' };
    readsTask({ context: { queuedRun }, status: 'scheduled' });

    await expect(
      runner().runOrQueueTask({ taskId: 'T-1', trigger: 'schedule' }),
    ).resolves.toMatchObject({ queuedAt: queuedRun.queuedAt });
    expect(acquireTaskRunSlot).toHaveBeenCalled();
    expect(taskModel.queueRun).not.toHaveBeenCalled();
  });

  it('does not queue a run on a task that changed in the meantime', async () => {
    taskModel.queueRun.mockResolvedValue(null);

    await expect(runner().runOrQueueTask({ taskId: 'T-1' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(mocks.scheduleRunQueueDrain).not.toHaveBeenCalled();
  });

  it('still reports the run as waiting when the scheduler is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.scheduleRunQueueDrain.mockRejectedValue(new Error('qstash'));

    await expect(runner().runOrQueueTask({ taskId: 'T-1' })).resolves.toMatchObject({
      queued: true,
    });
    expect(mocks.scheduleRunQueueDrain).toHaveBeenCalledTimes(3);
  });

  it('passes every other failure on', async () => {
    readsTask({ archivedAt: new Date() });

    await expect(runner().runOrQueueTask({ taskId: 'T-1' })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(taskModel.queueRun).not.toHaveBeenCalled();
  });
});
