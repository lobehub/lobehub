import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createStepRunner } from '@/server/workflows/testing/stepContext';

import { dispatchTopicAutoSummary } from './dispatch';

const mocks = vi.hoisted(() => ({
  hasBudget: vi.fn(),
  listCandidates: vi.fn(),
  payerStatus: vi.fn(),
  triggerDispatch: vi.fn(),
  triggerExecute: vi.fn(),
}));

vi.mock('@/database/server', () => ({ getServerDB: vi.fn().mockResolvedValue({}) }));
vi.mock('@/database/models/topicSummary', () => ({
  TopicSummaryModel: class {
    listCandidates = mocks.listCandidates;
  },
}));
vi.mock('@/server/services/topicAutoSummary', () => ({
  TopicAutoSummaryService: class {
    constructor(
      _db: unknown,
      private userId: string,
      private workspaceId?: string,
    ) {}
    payerStatus = (options: unknown) => mocks.payerStatus(this.userId, this.workspaceId, options);
  },
}));
vi.mock('@/server/workflows/topicAutoSummary', () => ({
  TopicAutoSummaryWorkflow: {
    triggerDispatch: mocks.triggerDispatch,
    triggerExecute: mocks.triggerExecute,
  },
}));

const createContext = (requestPayload: Record<string, unknown>) =>
  ({ requestPayload, run: createStepRunner() }) as never;

describe('dispatchTopicAutoSummary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasBudget.mockResolvedValue(true);
    mocks.payerStatus.mockImplementation(async (userId: string, workspaceId?: string) =>
      (await mocks.hasBudget(userId, workspaceId)) ? 'ready' : 'no-budget',
    );
    mocks.triggerDispatch.mockResolvedValue({ workflowRunId: 'next' });
    mocks.triggerExecute.mockResolvedValue({ workflowRunId: 'execute' });
  });

  it('uses the rolling 24-hour and one-hour idle defaults in dry-run mode', async () => {
    mocks.listCandidates.mockResolvedValue([]);
    const before = Date.now();

    const result = await dispatchTopicAutoSummary(createContext({ dryRun: true }));
    const after = Date.now();
    const options = mocks.listCandidates.mock.calls[0][0];

    expect(result).toMatchObject({ candidates: 0, dryRun: true, scheduled: 0 });
    expect(options.limit).toBe(100);
    expect(options.idleBefore.getTime()).toBeGreaterThanOrEqual(before - 60 * 60_000);
    expect(options.idleBefore.getTime()).toBeLessThanOrEqual(after - 60 * 60_000);
    expect(options.topicCreatedAfter.getTime()).toBeGreaterThanOrEqual(before - 24 * 3_600_000);
    expect(options.topicCreatedAfter.getTime()).toBeLessThanOrEqual(after - 24 * 3_600_000);
    expect(mocks.triggerExecute).not.toHaveBeenCalled();
  });

  it('counts every eligible dry-run page up to the operator limit', async () => {
    const createCandidates = (start: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `topic-${start + index}`,
        lastMessageUpdatedAt: `2026-07-31T10:${String(start + index).padStart(2, '0')}:00.402483Z`,
        userId: 'user-1',
        workspaceId: null,
      }));
    mocks.listCandidates
      .mockResolvedValueOnce(createCandidates(0, 2))
      .mockResolvedValueOnce(createCandidates(2, 2))
      .mockResolvedValueOnce(createCandidates(4, 1));

    const result = await dispatchTopicAutoSummary(
      createContext({ dryRun: true, maxTopics: 10, pageSize: 2 }),
    );

    expect(result).toMatchObject({ candidates: 5, dryRun: true, truncated: false });
    expect(mocks.listCandidates).toHaveBeenCalledTimes(3);
    expect(mocks.listCandidates.mock.calls[1][0].cursor).toEqual({
      id: 'topic-1',
      lastMessageUpdatedAt: '2026-07-31T10:01:00.402483Z',
    });
    expect(mocks.triggerDispatch).not.toHaveBeenCalled();
    expect(mocks.triggerExecute).not.toHaveBeenCalled();
  });

  it('reports when a dry run is truncated by maxTopics', async () => {
    const candidate = (id: string, minute: number) => ({
      id,
      lastMessageUpdatedAt: `2026-07-31T10:0${minute}:00.402483Z`,
      userId: 'user-1',
      workspaceId: null,
    });
    mocks.listCandidates
      .mockResolvedValueOnce([candidate('topic-1', 0), candidate('topic-2', 1)])
      .mockResolvedValueOnce([candidate('topic-3', 2)]);

    const result = await dispatchTopicAutoSummary(
      createContext({ dryRun: true, maxTopics: 2, pageSize: 2 }),
    );

    expect(result).toMatchObject({ candidates: 2, dryRun: true, truncated: true });
    expect(mocks.listCandidates).toHaveBeenCalledTimes(2);
  });

  it('honors operator parameters and schedules a cursor continuation', async () => {
    const candidates = [
      {
        id: 'topic-1',
        lastMessageUpdatedAt: '2026-07-31T10:00:00.402483Z',
        userId: 'user-1',
        workspaceId: null,
      },
      {
        id: 'topic-2',
        imported: true,
        lastMessageUpdatedAt: '2026-07-31T10:01:00.402483Z',
        userId: 'user-2',
        workspaceId: 'workspace-2',
      },
    ];
    mocks.listCandidates.mockResolvedValue(candidates);

    const result = await dispatchTopicAutoSummary(
      createContext({
        force: true,
        idleMinutes: 90,
        lookbackHours: 48,
        maxTopics: 10,
        pageSize: 2,
      }),
    );

    expect(result).toMatchObject({ hasNextPage: true, processed: 2, scheduled: 2 });
    expect(mocks.listCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ force: true, limit: 2 }),
    );
    expect(mocks.triggerExecute).toHaveBeenCalledTimes(2);
    expect(mocks.triggerExecute).toHaveBeenLastCalledWith({
      force: true,
      topicId: 'topic-2',
      userId: 'user-2',
      workspaceId: 'workspace-2',
    });
    expect(mocks.triggerDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: {
          id: 'topic-2',
          imported: true,
          lastMessageUpdatedAt: '2026-07-31T10:01:00.402483Z',
        },
        processed: 2,
      }),
    );
  });

  describe('budget', () => {
    const candidate = (id: string, userId: string, workspaceId: string | null = null) => ({
      id,
      lastMessageUpdatedAt: '2026-07-31T10:00:00.402483Z',
      userId,
      workspaceId,
    });
    const scheduledIds = () => mocks.triggerExecute.mock.calls.map(([payload]) => payload.topicId);

    it('skips the topics of a user or workspace without budget, asking once per payer', async () => {
      mocks.listCandidates.mockResolvedValue([
        candidate('poor-1', 'poor'),
        candidate('poor-2', 'poor'),
        candidate('rich-1', 'rich'),
        // The same user pays from another pool inside a workspace.
        candidate('poor-in-ws', 'poor', 'ws-rich'),
        candidate('rich-in-poor-ws', 'rich', 'ws-poor'),
      ]);
      mocks.hasBudget.mockImplementation(async (userId: string, workspaceId?: string) =>
        workspaceId ? workspaceId !== 'ws-poor' : userId !== 'poor',
      );

      const result = await dispatchTopicAutoSummary(createContext({}));

      expect(scheduledIds()).toEqual(['rich-1', 'poor-in-ws']);
      expect(mocks.hasBudget).toHaveBeenCalledTimes(4);
      expect(result).toMatchObject({ processed: 2, scheduled: 2, skippedWithoutBudget: 3 });
    });

    it('moves past a full page without budget without using up maxTopics', async () => {
      mocks.listCandidates.mockResolvedValue([candidate('t-1', 'poor'), candidate('t-2', 'poor')]);
      mocks.hasBudget.mockResolvedValue(false);

      const result = await dispatchTopicAutoSummary(createContext({ maxTopics: 2, pageSize: 2 }));

      expect(result).toMatchObject({ hasNextPage: true, processed: 0, scheduled: 0 });
      expect(mocks.triggerExecute).not.toHaveBeenCalled();
      expect(mocks.triggerDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: expect.objectContaining({ id: 't-2' }), processed: 0 }),
      );
    });

    it('asks once per payer over the pages of a run and logs the run totals on the last page', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      mocks.hasBudget.mockImplementation(async (userId: string) => userId !== 'poor');
      mocks.listCandidates
        .mockResolvedValueOnce([candidate('poor-1', 'poor'), candidate('poor-2', 'poor')])
        .mockResolvedValueOnce([candidate('poor-3', 'poor'), candidate('rich-1', 'rich')])
        .mockResolvedValueOnce([candidate('poor-4', 'poor')]);

      await dispatchTopicAutoSummary(createContext({ pageSize: 2 }));
      await dispatchTopicAutoSummary(createContext(mocks.triggerDispatch.mock.calls[0][0]));
      expect(info).not.toHaveBeenCalled();
      const result = await dispatchTopicAutoSummary(
        createContext(mocks.triggerDispatch.mock.calls[1][0]),
      );

      expect(mocks.hasBudget.mock.calls.map(([userId]) => userId)).toEqual(['poor', 'rich']);
      expect(scheduledIds()).toEqual(['rich-1']);
      expect(result).toMatchObject({ hasNextPage: false, processed: 1, skippedWithoutBudget: 4 });
      expect(info).toHaveBeenCalledTimes(1);
      expect(JSON.parse(info.mock.calls[0][0].replace('[topic-auto-summary] ', ''))).toEqual({
        event: 'topic_auto_summary.dispatch_finished',
        maxTopics: 500,
        pausedPayers: 0,
        payersWithoutBudget: 1,
        reachedMaxTopics: false,
        scheduled: 1,
        skippedPaused: 0,
        skippedWithoutBudget: 4,
      });
    });

    it('reads full pages and stops at maxTopics when few topics are left to schedule', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {});
      mocks.hasBudget.mockImplementation(async (userId: string) => userId !== 'poor');
      mocks.listCandidates.mockResolvedValue([
        candidate('poor-1', 'poor'),
        candidate('rich-1', 'rich'),
        candidate('rich-2', 'rich'),
      ]);

      const result = await dispatchTopicAutoSummary(
        createContext({ maxTopics: 500, pageSize: 3, processed: 499 }),
      );

      expect(mocks.listCandidates).toHaveBeenCalledWith(expect.objectContaining({ limit: 3 }));
      expect(scheduledIds()).toEqual(['rich-1']);
      expect(result).toMatchObject({
        hasNextPage: false,
        processed: 500,
        skippedWithoutBudget: 1,
      });
    });

    it('schedules a payer again once the budget is back', async () => {
      mocks.listCandidates.mockResolvedValue([candidate('t-1', 'user-1')]);

      mocks.hasBudget.mockResolvedValue(false);
      await dispatchTopicAutoSummary(createContext({}));
      expect(scheduledIds()).toEqual([]);

      mocks.hasBudget.mockResolvedValue(true);
      await dispatchTopicAutoSummary(createContext({}));
      expect(scheduledIds()).toEqual(['t-1']);
    });

    it('still schedules a payer whose budget check failed', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.listCandidates.mockResolvedValue([candidate('t-1', 'a'), candidate('t-2', 'b')]);
      mocks.hasBudget.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(true);

      await dispatchTopicAutoSummary(createContext({}));

      expect(scheduledIds()).toEqual(['t-1', 't-2']);
    });
  });

  describe('a payer whose model keeps failing', () => {
    const topicsOf = (userId: string, count: number, from = 0) =>
      Array.from({ length: count }, (_, index) => ({
        id: `${userId}-${from + index}`,
        lastMessageUpdatedAt: '2026-07-31T10:00:00.402483Z',
        userId,
        workspaceId: null,
      }));
    const scheduledIds = () => mocks.triggerExecute.mock.calls.map(([payload]) => payload.topicId);

    it('is skipped while the breaker is open, without using up maxTopics', async () => {
      mocks.payerStatus.mockImplementation(async (userId: string) =>
        userId === 'broken' ? 'paused' : 'ready',
      );
      mocks.listCandidates.mockResolvedValue([...topicsOf('broken', 3), ...topicsOf('fine', 2)]);

      const result = await dispatchTopicAutoSummary(createContext({ maxTopics: 2, pageSize: 5 }));

      expect(scheduledIds()).toEqual(['fine-0', 'fine-1']);
      expect(result).toMatchObject({ processed: 2, skippedPaused: 3, skippedWithoutBudget: 0 });
    });

    it('gets a single topic scheduled over all pages of a run once the cooldown is over', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      mocks.payerStatus.mockResolvedValue('probe');
      mocks.listCandidates
        .mockResolvedValueOnce(topicsOf('broken', 2))
        .mockResolvedValueOnce(topicsOf('broken', 1, 2));

      await dispatchTopicAutoSummary(createContext({ pageSize: 2 }));
      await dispatchTopicAutoSummary(createContext(mocks.triggerDispatch.mock.calls[0][0]));

      expect(scheduledIds()).toEqual(['broken-0']);
      expect(mocks.payerStatus).toHaveBeenCalledTimes(1);
      expect(info.mock.calls[0][0]).toContain('"skippedPaused":2');
    });

    it('passes an operator force on to the check', async () => {
      mocks.listCandidates.mockResolvedValue(topicsOf('broken', 1));

      await dispatchTopicAutoSummary(createContext({ force: true }));

      expect(mocks.payerStatus).toHaveBeenCalledWith('broken', undefined, { force: true });
    });
  });

  it('rejects a malformed cursor instead of querying with an invalid date', async () => {
    mocks.listCandidates.mockResolvedValue([]);

    await expect(
      dispatchTopicAutoSummary(
        createContext({ cursor: { id: 'topic-1', lastMessageUpdatedAt: 'not-a-date' } }),
      ),
    ).rejects.toThrow('Invalid topic auto summary cursor timestamp');
    expect(mocks.listCandidates).not.toHaveBeenCalled();
  });
});
