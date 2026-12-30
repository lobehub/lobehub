import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskModel } from '@/database/models/task';
import { TaskTopicModel } from '@/database/models/taskTopic';

import { TaskRunnerService } from './index';

const mocks = vi.hoisted(() => ({
  execAgent: vi.fn(),
  getAgentAgencyConfig: vi.fn(),
  getAgentModelConfig: vi.fn(),
}));

vi.mock('@/database/models/task', () => ({ TaskModel: vi.fn() }));
vi.mock('@/database/models/taskTopic', () => ({ TaskTopicModel: vi.fn() }));
vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return {
      getAgentAgencyConfig: mocks.getAgentAgencyConfig,
      getAgentModelConfig: mocks.getAgentModelConfig,
    };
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

describe('TaskRunnerService.runTask Channel delivery', () => {
  const db = {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  } as any;
  let taskModel: Record<string, ReturnType<typeof vi.fn>>;

  const setupTask = (config: Record<string, unknown>) => {
    const task = {
      assigneeAgentId: 'agt_codex',
      config,
      id: 'task-1',
      identifier: 'T-1',
      status: 'backlog',
      totalTopics: 0,
    };
    taskModel = {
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
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(TaskTopicModel).mockImplementation(function () {
      return {
        add: vi.fn(),
        findByTaskId: vi.fn().mockResolvedValue([]),
        updateStatus: vi.fn(),
      } as any;
    });
    mocks.execAgent.mockResolvedValue({ operationId: 'op-1', success: true, topicId: 'tpc-1' });
    mocks.getAgentModelConfig.mockResolvedValue({ model: 'codex', provider: 'openai' });
    mocks.getAgentAgencyConfig.mockResolvedValue({ heterogeneousProvider: { type: 'codex' } });
  });

  it('gives a run of a stored Channel delivery the card tool and no Channel instruction', async () => {
    setupTask({
      delivery: { channelId: 'chn_1', threadId: null },
      model: 'codex',
      provider: 'openai',
    });

    await new TaskRunnerService(db, 'user-1').runTask({ taskId: 'T-1' });

    const [params] = mocks.execAgent.mock.calls[0];
    expect(params.additionalPluginIds).toContain('lobe-a2ui');
    // Without collaboration channels the delivery instruction is empty.
    expect(params.instructions ?? '').toBe('');
  });

  it('adds nothing for an external agent without a Channel delivery', async () => {
    setupTask({ model: 'codex', provider: 'openai' });

    await new TaskRunnerService(db, 'user-1').runTask({ taskId: 'T-1' });

    const [params] = mocks.execAgent.mock.calls[0];
    expect(params.additionalPluginIds).not.toContain('lobe-a2ui');
    expect(params).not.toHaveProperty('instructions');
  });

  describe('card of the brief', () => {
    const runWith = async (
      config: Record<string, unknown> = {},
      { review, trigger }: { review?: boolean; trigger?: 'goal' | 'schedule' } = {},
    ) => {
      mocks.getAgentAgencyConfig.mockResolvedValue({});
      setupTask({ model: 'm', provider: 'p', ...config });
      if (review) taskModel.getReviewConfig.mockReturnValue({ enabled: true });
      await new TaskRunnerService(db, 'user-1').runTask({ taskId: 'T-1', trigger });
      return mocks.execAgent.mock.calls[0][0];
    };

    it('lets a run draw the card its brief will carry', async () => {
      const params = await runWith({}, { trigger: 'schedule' });
      expect(params.additionalPluginIds).toContain('lobe-a2ui');
      expect(params.instructions).toContain('Do not repeat the title of the brief');
    });

    it.each([
      ['a Goal round', {}, { trigger: 'goal' as const }],
      ['a reviewed task', {}, { review: true }],
    ])('adds nothing for %s, which gets no such brief', async (_name, config, options) => {
      const params = await runWith(config, options);
      expect(params.additionalPluginIds).not.toContain('lobe-a2ui');
      expect(params).not.toHaveProperty('instructions');
    });

    it('gives a run that writes its own briefs both tools', async () => {
      const params = await runWith({ brief: { mode: 'agent' } });
      expect(params.additionalPluginIds).toEqual(
        expect.arrayContaining(['builtin-brief', 'lobe-a2ui']),
      );
      expect(params).not.toHaveProperty('instructions');
    });
  });
});
