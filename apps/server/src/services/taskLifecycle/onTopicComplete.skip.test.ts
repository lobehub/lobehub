// @vitest-environment node
import type { TaskItem } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskLifecycleService } from './index';

const fakeScheduler = {
  cancelScheduled: vi.fn().mockResolvedValue(undefined),
  scheduleNextTopic: vi.fn().mockResolvedValue('msg-new'),
};

vi.mock('@/server/services/taskRunner', () => ({
  TaskRunnerService: vi.fn(function () {
    return {
      cascadeOnCompletion: vi.fn().mockResolvedValue({ failed: [], paused: [], started: [] }),
    };
  }),
}));

vi.mock('@/server/services/taskScheduler', () => ({
  createTaskSchedulerModule: () => fakeScheduler,
}));

vi.mock('@/database/models/verifyRun', () => ({
  VerifyRunModel: vi.fn(function () {
    return { findByOperation: vi.fn().mockResolvedValue(undefined) };
  }),
}));

vi.mock('@/database/models/goal', () => ({
  GoalModel: vi.fn(function () {
    return { findByGraphTask: vi.fn().mockResolvedValue(undefined) };
  }),
}));

const notifyCompleted = vi.fn().mockResolvedValue(undefined);
const notifyFailed = vi.fn().mockResolvedValue(undefined);
vi.mock('@/business/server/task/notifyScheduledTaskResult', () => ({
  notifyScheduledTaskCompleted: (...args: unknown[]) => notifyCompleted(...args),
  notifyScheduledTaskFailed: (...args: unknown[]) => notifyFailed(...args),
}));
vi.mock('@/business/server/task/notifyTaskRunFailed', () => ({
  notifyTaskRunFailed: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/business/server/task/onTaskRunCompleted', () => ({
  onTaskRunCompleted: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/business/server/task/onTaskSettled', () => ({
  onTaskSettled: vi.fn().mockResolvedValue(undefined),
}));

const postToChannel = vi.fn().mockResolvedValue('posted');
vi.mock('@/server/services/task/channelDelivery', () => ({
  postTaskRunToChannel: (...args: unknown[]) => postToChannel(...args),
}));

const scheduleTask = (overrides: Partial<TaskItem> = {}): TaskItem =>
  ({
    automationMode: 'schedule',
    config: {},
    context: {},
    error: null,
    id: 'task-1',
    identifier: 'T-1',
    instruction: 'post a digest when something changed',
    name: 'Digest',
    schedulePattern: '0 9 * * *',
    status: 'running',
    ...overrides,
  }) as unknown as TaskItem;

const doneParams = (operationId = 'op-1') => ({
  operationId,
  reason: 'done',
  runTrigger: 'schedule' as const,
  taskId: 'task-1',
  taskIdentifier: 'T-1',
  topicId: 'topic-1',
});

const errorParams = () => ({ ...doneParams(), errorMessage: 'boom', reason: 'error' });

const skipRequestedBy = (operationId: string) =>
  ({ skip: { requestedByOperationId: operationId } }) as TaskItem['context'];

describe('TaskLifecycleService.onTopicComplete — skipped runs and success notifications', () => {
  let service: TaskLifecycleService;
  let findById: ReturnType<typeof vi.fn>;
  let updateStatus: ReturnType<typeof vi.fn>;
  let updateRunStatus: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    notifyCompleted.mockReset().mockResolvedValue(undefined);
    notifyFailed.mockReset().mockResolvedValue(undefined);
    postToChannel.mockReset().mockResolvedValue('posted');

    service = new TaskLifecycleService({} as any, 'user-1');
    findById = vi.fn();
    updateStatus = vi.fn().mockResolvedValue(null);
    updateRunStatus = vi.fn().mockResolvedValue(undefined);

    const taskModel = (service as any).taskModel;
    taskModel.findById = findById;
    taskModel.updateStatus = updateStatus;
    taskModel.updateStatusIfCurrent = vi.fn();
    taskModel.updateContext = vi.fn().mockResolvedValue(null);
    taskModel.updateHeartbeat = vi.fn().mockResolvedValue(undefined);
    taskModel.getCheckpointConfig = vi.fn().mockReturnValue({});
    taskModel.shouldPauseOnTopicComplete = vi.fn().mockReturnValue(false);
    (service as any).taskTopicModel.updateStatus = updateRunStatus;
    (service as any).taskTopicModel.updateHandoffContent = vi.fn().mockResolvedValue(undefined);
    (service as any).briefModel.create = vi.fn().mockResolvedValue(undefined);
    (service as any).briefModel.hasUnresolvedUrgentByTask = vi.fn().mockResolvedValue(false);
    (service as any).systemAgentService.getUserLocale = vi.fn().mockResolvedValue('en-US');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('settles a run that reported nothing to do as skipped, quietly, and re-arms the schedule', async () => {
    findById.mockResolvedValue(scheduleTask({ context: skipRequestedBy('op-1') }));

    await service.onTopicComplete(doneParams());

    expect(updateRunStatus).toHaveBeenCalledWith('task-1', 'topic-1', 'skipped', {
      reportedOperationId: 'op-1',
    });
    expect(notifyCompleted).not.toHaveBeenCalled();
    expect(postToChannel).not.toHaveBeenCalled();
    expect(updateStatus).toHaveBeenCalledWith('task-1', 'scheduled', { error: null });
  });

  it("ignores another run's skip request: this run completes and notifies", async () => {
    findById.mockResolvedValue(scheduleTask({ context: skipRequestedBy('op-old') }));

    await service.onTopicComplete(doneParams('op-1'));

    expect(updateRunStatus).toHaveBeenCalledWith('task-1', 'topic-1', 'completed', {
      reportedOperationId: 'op-1',
    });
    expect(notifyCompleted).toHaveBeenCalledTimes(1);
    expect(postToChannel).toHaveBeenCalledTimes(1);
  });

  it('never settles a task without automation as skipped', async () => {
    findById.mockResolvedValue(
      scheduleTask({ automationMode: null, context: skipRequestedBy('op-1') }),
    );

    await service.onTopicComplete({ ...doneParams(), runTrigger: 'manual' });

    expect(updateRunStatus).toHaveBeenCalledWith('task-1', 'topic-1', 'completed', {
      reportedOperationId: 'op-1',
    });
  });

  it('a skipped run that then fails still settles as failed and notifies the failure', async () => {
    findById.mockResolvedValue(scheduleTask({ context: skipRequestedBy('op-1') }));

    await service.onTopicComplete(errorParams());

    expect(updateRunStatus).not.toHaveBeenCalledWith(
      'task-1',
      'topic-1',
      'skipped',
      expect.anything(),
    );
    expect(notifyFailed).toHaveBeenCalledTimes(1);
  });

  describe('config.schedule.notifyOnSuccess = false', () => {
    const mutedTask = () => scheduleTask({ config: { schedule: { notifyOnSuccess: false } } });

    it('a successful scheduled run sends no success notification but still delivers', async () => {
      findById.mockResolvedValue(mutedTask());

      await service.onTopicComplete(doneParams());

      expect(updateRunStatus).toHaveBeenCalledWith('task-1', 'topic-1', 'completed', {
        reportedOperationId: 'op-1',
      });
      expect(notifyCompleted).not.toHaveBeenCalled();
      expect(postToChannel).toHaveBeenCalledTimes(1);
    });

    it('a failed scheduled run still notifies', async () => {
      findById.mockResolvedValue(mutedTask());

      await service.onTopicComplete(errorParams());

      expect(notifyFailed).toHaveBeenCalledWith(
        expect.objectContaining({ runTrigger: 'schedule', taskId: 'task-1' }),
      );
    });
  });

  it('notifies on success when the switch is explicitly on', async () => {
    findById.mockResolvedValue(scheduleTask({ config: { schedule: { notifyOnSuccess: true } } }));

    await service.onTopicComplete(doneParams());

    expect(notifyCompleted).toHaveBeenCalledTimes(1);
  });

  describe('Channel delivery without an explicit notifyOnSuccess', () => {
    const deliveredTask = (config: Record<string, unknown> = {}) =>
      scheduleTask({ config: { delivery: { channelId: 'chn_1', threadId: null }, ...config } });

    it('sends no success notification, while the answer is posted to the Channel', async () => {
      findById.mockResolvedValue(deliveredTask());

      await service.onTopicComplete(doneParams());

      expect(updateRunStatus).toHaveBeenCalledWith('task-1', 'topic-1', 'completed', {
        reportedOperationId: 'op-1',
      });
      expect(notifyCompleted).not.toHaveBeenCalled();
      expect(postToChannel).toHaveBeenCalledTimes(1);
    });

    it('still notifies on failure', async () => {
      findById.mockResolvedValue(deliveredTask());

      await service.onTopicComplete(errorParams());

      expect(notifyFailed).toHaveBeenCalledWith(
        expect.objectContaining({ runTrigger: 'schedule', taskId: 'task-1' }),
      );
    });

    it('honors an explicit notifyOnSuccess: true', async () => {
      findById.mockResolvedValue(deliveredTask({ schedule: { notifyOnSuccess: true } }));

      await service.onTopicComplete(doneParams());

      expect(notifyCompleted).toHaveBeenCalledTimes(1);
      expect(postToChannel).toHaveBeenCalledTimes(1);
    });
  });
});
