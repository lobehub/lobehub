// @vitest-environment node
import type { TaskItem } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskLifecycleService } from './index';

const { generateObject } = vi.hoisted(() => ({ generateObject: vi.fn() }));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn().mockResolvedValue({ generateObject }),
}));
vi.mock('@/server/services/taskScheduler', () => ({
  createTaskSchedulerModule: () => ({ cancelScheduled: vi.fn(), scheduleNextTopic: vi.fn() }),
}));
vi.mock('@/server/services/taskRunner', () => ({ TaskRunnerService: vi.fn() }));
vi.mock('@/server/services/llmGenerationTracing', () => ({
  getLLMGenerationTracingService: () => ({ isEnabled: () => false }),
}));

const task = {
  automationMode: 'schedule',
  config: {},
  id: 'task-1',
  identifier: 'T-1',
  instruction: 'Watch the failure rate',
  name: 'Monitoring',
} as unknown as TaskItem;

const surface = {
  catalogId: 'https://lobehub.com/a2ui/catalog/v1',
  fallback: '4.2%',
  operations: [
    {
      updateComponents: {
        components: [{ component: 'Stat', id: 'root', label: 'Failure rate', value: '4.2%' }],
        surfaceId: 'rate',
      },
      version: '1.0',
    },
  ],
  surfaceId: 'rate',
  version: '1.0',
};

describe('TaskLifecycleService brief card', () => {
  const create = vi.fn();
  const listToolStatesByOperationId = vi.fn();

  const synthesize = async () => {
    const service = new TaskLifecycleService({} as any, 'user-1') as any;
    service.briefModel.create = create;
    service.messageModel.listToolStatesByOperationId = listToolStatesByOperationId;
    service.taskModel.getDocumentsPinnedSince = vi.fn().mockResolvedValue([]);
    service.taskModel.getReviewConfig = vi.fn().mockReturnValue(undefined);
    service.taskTopicModel.findByTopicId = vi.fn().mockResolvedValue(undefined);
    service.taskTopicModel.updateBriefDecision = vi.fn();
    service.systemAgentService.getTaskModelConfig = vi
      .fn()
      .mockResolvedValue({ model: 'm', provider: 'p' });
    service.systemAgentService.getUserLocale = vi.fn().mockResolvedValue('zh-CN');
    await service.synthesizeTopicBrief(
      'task-1',
      'T-1',
      'topic-1',
      'The failure rate went over the line at noon.',
      'done',
      task,
      { operationId: 'op-1' },
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    listToolStatesByOperationId.mockResolvedValue([{ surface }]);
  });

  it('carries the card the run drew', async () => {
    generateObject.mockResolvedValue({ noChange: false, summary: 'S', title: 'Over the line' });

    await synthesize();

    expect(listToolStatesByOperationId).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-1', topicId: 'topic-1' }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { surface: expect.objectContaining({ surfaceId: 'rate' }) },
        priority: 'normal',
        title: 'Over the line',
      }),
    );
  });

  it('marks a run with nothing new, low priority and without its card', async () => {
    generateObject.mockResolvedValue({ noChange: true, summary: 'S', title: 'All as before' });

    await synthesize();

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { noChange: true }, priority: 'info' }),
    );
  });

  it('still writes the brief when the card cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    generateObject.mockResolvedValue({ summary: 'S', title: 'Report' });
    listToolStatesByOperationId.mockRejectedValue(new Error('db down'));

    await synthesize();

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: {}, priority: 'normal', title: 'Report' }),
    );
  });
});
