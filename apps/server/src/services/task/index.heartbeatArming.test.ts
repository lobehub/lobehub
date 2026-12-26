// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskModel } from '@/database/models/task';
import type { LobeChatDatabase } from '@/database/type';

import { TaskService } from './index';

const { cancelScheduled, scheduleNextTopic } = vi.hoisted(() => ({
  cancelScheduled: vi.fn(),
  scheduleNextTopic: vi.fn(),
}));

vi.mock('../trash', () => ({ trashTasksInTransaction: vi.fn() }));
vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/task', () => ({
  TaskModel: vi.fn(),
  taskActivityActor: (actor: { agentId?: string | null; userId?: string | null }) => ({
    actorAgentId: actor.agentId ?? null,
    actorKind: actor.agentId ? 'agent' : actor.userId ? 'user' : 'system',
    actorUserId: actor.agentId ? null : (actor.userId ?? null),
  }),
}));
vi.mock('@/database/models/goalGraph', () => ({
  GoalGraphModel: vi.fn().mockImplementation(function () {
    return { findGoalByTaskId: vi.fn().mockResolvedValue(undefined) };
  }),
}));
vi.mock('@/database/models/taskTopic', () => ({ TaskTopicModel: vi.fn() }));
vi.mock('@/database/models/topic', () => ({ TopicModel: vi.fn() }));
vi.mock('@/database/models/brief', () => ({ BriefModel: vi.fn() }));
vi.mock('@/database/models/rbac', () => ({ RbacModel: vi.fn() }));
vi.mock('@/database/models/workspaceMember', () => ({ WorkspaceMemberModel: vi.fn() }));
vi.mock('@/database/models/taskLabel', () => ({
  TaskLabelModel: vi.fn(function () {
    return { getTaskLabels: vi.fn().mockResolvedValue([]) };
  }),
}));
vi.mock('@/database/models/user', () => ({
  UserModel: { findByIds: vi.fn().mockResolvedValue([]) },
}));
vi.mock('@/server/services/verify/taskAcceptanceResolution', () => ({
  resolveTaskAcceptance: vi.fn(),
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn().mockImplementation(function () {
    return { interruptTask: vi.fn() };
  }),
}));
vi.mock('@/server/services/taskScheduler', () => ({
  createTaskSchedulerModule: () => ({ cancelScheduled, scheduleNextTopic }),
}));
vi.mock('@/server/services/file/resolveAttachments', () => ({
  resolveAttachmentMetadata: vi.fn().mockResolvedValue([]),
}));

// Heartbeat arming on column writes (#25192) lives here rather than in
// index.test.ts, which is already over the source-layout line limit.
describe('TaskService heartbeat arming on column writes', () => {
  const db = {} as LobeChatDatabase;
  // The editor enabling heartbeat on a public task is not its creator.
  const editorId = 'editor-1';
  const creatorId = 'creator-1';

  const mockTaskModel = {
    findById: vi.fn(),
    lockForUpdate: vi.fn().mockResolvedValue(true),
    update: vi.fn(),
    updateContext: vi.fn(),
    updateWithLog: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (db as any).transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
    cancelScheduled.mockResolvedValue(undefined);
    scheduleNextTopic.mockResolvedValue('tick-new');
    (TaskModel as any).mockImplementation(function () {
      return mockTaskModel;
    });
  });

  const idleScheduled = {
    automationMode: 'schedule',
    context: { scheduler: { tickMessageId: 'tick-old' } },
    createdByUserId: creatorId,
    heartbeatInterval: null,
    id: 'task_001',
    schedulePattern: '0 9 * * *',
    status: 'scheduled',
  };

  it('seeds a heartbeat tick when an idle scheduled task switches to heartbeat (#25192)', async () => {
    // The status is `scheduled` before and after the switch, so neither
    // the status-transition seeding nor the lifecycle re-arm ever runs;
    // without seeding here the task stays scheduled forever.
    mockTaskModel.findById.mockResolvedValue(idleScheduled);
    mockTaskModel.updateWithLog.mockResolvedValue({
      automationMode: 'heartbeat',
      heartbeatInterval: 1800,
      id: 'task_001',
      status: 'scheduled',
    });

    await new TaskService(db, editorId, 'ws-1').updateTaskWithAssigneeLock(
      'task_001',
      { automationMode: 'heartbeat', heartbeatInterval: 1800 },
      { userId: editorId },
    );

    // Published under the creator's identity, not the editor's:
    // runHeartbeatTick filters on createdByUserId.
    expect(scheduleNextTopic).toHaveBeenCalledWith({
      delay: 1800,
      taskId: 'task_001',
      tickToken: expect.any(String),
      userId: creatorId,
    });
    expect(cancelScheduled).toHaveBeenCalledWith('tick-old');
    expect(mockTaskModel.updateContext).toHaveBeenCalledWith('task_001', {
      scheduler: {
        consecutiveFailures: 0,
        scheduledAt: expect.any(String),
        tickMessageId: 'tick-new',
        tickToken: expect.any(String),
      },
    });
  });

  it('does not arm when the same request pauses the task', async () => {
    mockTaskModel.findById.mockResolvedValue(idleScheduled);
    mockTaskModel.updateWithLog.mockResolvedValue({ id: 'task_001', status: 'scheduled' });

    await new TaskService(db, editorId, 'ws-1').updateTaskWithAssigneeLock(
      'task_001',
      { automationMode: 'heartbeat', heartbeatInterval: 1800 },
      { userId: editorId },
      { finalStatus: 'paused' },
    );

    expect(scheduleNextTopic).not.toHaveBeenCalled();
  });

  it('does not re-arm a heartbeat task that is already live on a column write', async () => {
    mockTaskModel.findById.mockResolvedValue({
      ...idleScheduled,
      automationMode: 'heartbeat',
      context: { scheduler: { tickMessageId: 'tick-live' } },
      heartbeatInterval: 1800,
      schedulePattern: null,
    });
    mockTaskModel.updateWithLog.mockResolvedValue({ id: 'task_001', status: 'scheduled' });

    await new TaskService(db, editorId, 'ws-1').updateTaskWithAssigneeLock(
      'task_001',
      { heartbeatInterval: 3600 },
      { userId: editorId },
    );

    expect(scheduleNextTopic).not.toHaveBeenCalled();
  });

  it('rolls the automation columns back when the heartbeat tick cannot be published', async () => {
    mockTaskModel.findById.mockResolvedValue({ ...idleScheduled, context: {} });
    mockTaskModel.updateWithLog.mockResolvedValue({
      automationMode: 'heartbeat',
      heartbeatInterval: 1800,
      id: 'task_001',
      status: 'scheduled',
    });
    scheduleNextTopic.mockRejectedValueOnce(new Error('qstash unavailable'));

    await expect(
      new TaskService(db, editorId, 'ws-1').updateTaskWithAssigneeLock(
        'task_001',
        { automationMode: 'heartbeat', heartbeatInterval: 1800 },
        { userId: editorId },
      ),
    ).rejects.toThrow('qstash unavailable');

    expect(mockTaskModel.updateWithLog).toHaveBeenLastCalledWith(
      'task_001',
      { automationMode: 'schedule', heartbeatInterval: null, schedulePattern: '0 9 * * *' },
      { userId: editorId },
    );
  });
});
