// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ExpertiseHistoryWorkflow } from '.';
import { runExpertiseHistoryWorkflow } from './run';

const listHistoricalTopics = vi.fn();

vi.mock('@/database/server', () => ({
  getServerDB: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/server/services/expertise/ingestion', () => ({
  ExpertiseIngestionService: vi.fn().mockImplementation(function () {
    return { listHistoricalTopics };
  }),
}));

vi.mock('@/server/workflows/step', () => ({
  runStep: vi.fn((_ctx: unknown, _name: string, fn: () => unknown) => fn()),
}));

describe('runExpertiseHistoryWorkflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(ExpertiseHistoryWorkflow, 'triggerTopic').mockResolvedValue({
      workflowRunId: 'wf-topic',
    } as any);
    vi.spyOn(ExpertiseHistoryWorkflow, 'trigger').mockResolvedValue({
      workflowRunId: 'wf-next',
    } as any);
  });

  it('schedules explicit topicIds directly without scanning all history', async () => {
    const result = await runExpertiseHistoryWorkflow({
      requestPayload: {
        agentId: 'agent-1',
        topicIds: ['t-1', 't-2', 't-3'],
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
    } as any);

    expect(result).toEqual({ scanned: 3 });
    expect(listHistoricalTopics).not.toHaveBeenCalled();
    expect(ExpertiseHistoryWorkflow.triggerTopic).toHaveBeenCalledTimes(3);
    expect(ExpertiseHistoryWorkflow.triggerTopic).toHaveBeenNthCalledWith(1, {
      agentId: 'agent-1',
      topicId: 't-1',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });
    expect(ExpertiseHistoryWorkflow.trigger).not.toHaveBeenCalled();
  });

  it('chains remaining explicit topicIds beyond one 50-topic batch', async () => {
    const topicIds = Array.from({ length: 53 }, (_, i) => `t-${i + 1}`);

    const result = await runExpertiseHistoryWorkflow({
      requestPayload: {
        agentId: 'agent-1',
        topicIds,
        userId: 'user-1',
      },
    } as any);

    expect(result).toEqual({ scanned: 50 });
    expect(ExpertiseHistoryWorkflow.triggerTopic).toHaveBeenCalledTimes(50);
    expect(ExpertiseHistoryWorkflow.trigger).toHaveBeenCalledWith({
      agentId: 'agent-1',
      topicIds: ['t-51', 't-52', 't-53'],
      userId: 'user-1',
    });
  });
});
