import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createStepRunner } from '@/server/workflows/testing/stepContext';

const mocks = vi.hoisted(() => ({
  checkGuard: vi.fn(),
  filterMemoryEnabledUserIds: vi.fn(),
  filterPersonaDue: vi.fn(),
  listAutoMemoryUserIds: vi.fn(),
  listTopics: vi.fn(),
  processTopic: vi.fn(),
  triggerAutoPersona: vi.fn(),
  triggerAutoUser: vi.fn(),
  triggerConsolidation: vi.fn(),
  updatePersona: vi.fn(),
}));

vi.mock('@/business/server/autoMemory', () => ({
  listAutoMemoryUserIds: mocks.listAutoMemoryUserIds,
}));
vi.mock('@/database/models/userMemory/autoMemory', () => ({
  filterMemoryEnabledUserIds: mocks.filterMemoryEnabledUserIds,
}));
vi.mock('@/database/server', () => ({ getServerDB: async () => ({}) }));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.test' } }));
vi.mock('@/server/globalConfig/parseMemoryExtractionConfig', () => ({
  parseMemoryExtractionConfig: () => ({ webhook: {} }),
}));
vi.mock('@/server/services/memory/userMemory/extract', () => ({
  MemoryExtractionWorkflowService: {
    triggerAutoPersona: mocks.triggerAutoPersona,
    triggerAutoUser: mocks.triggerAutoUser,
    triggerConsolidation: mocks.triggerConsolidation,
  },
}));
vi.mock('@/server/services/memory/userMemory/auto/service', () => ({
  AutoMemoryService: vi.fn(function () {
    return { listTopics: mocks.listTopics, processTopic: mocks.processTopic };
  }),
}));
vi.mock('@/server/services/memory/userMemory/auto/persona', () => ({
  AutoPersonaService: vi.fn(function () {
    return { update: mocks.updatePersona };
  }),
  filterPersonaDue: mocks.filterPersonaDue,
}));
vi.mock('../runGuard', () => ({
  checkGuard: mocks.checkGuard,
  ensureWorkflowStarted: vi.fn().mockResolvedValue({ started: true }),
}));

const { autoDispatchHandler } = await import('../autoDispatch');
const { autoProcessUserHandler } = await import('../autoProcessUser');
const { autoUpdatePersonaHandler } = await import('../autoUpdatePersona');

const context = (requestPayload: unknown) =>
  ({ requestPayload, run: createStepRunner(), workflowRunId: 'wfr' }) as never;
const blocked = { response: { skipped: true }, result: false };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkGuard.mockReset().mockResolvedValue({ result: true });
  mocks.filterMemoryEnabledUserIds.mockImplementation(async (_db: unknown, ids: string[]) => ids);
});

describe('autoDispatchHandler', () => {
  it('starts extraction for every entitled user, page after page', async () => {
    const page = Array.from({ length: 200 }).map((_, i) => `u${String(i).padStart(3, '0')}`);
    mocks.listAutoMemoryUserIds.mockResolvedValueOnce(page).mockResolvedValueOnce(['z1']);
    // A page the filter empties must not end the listing.
    mocks.filterMemoryEnabledUserIds.mockResolvedValueOnce([]);

    expect(await autoDispatchHandler(context({ task: 'extract' }))).toEqual({
      task: 'extract',
      users: 1,
    });
    expect(mocks.listAutoMemoryUserIds).toHaveBeenLastCalledWith({
      afterUserId: 'u199',
      limit: 200,
    });
    expect(mocks.triggerAutoUser.mock.calls.map(([id]) => id)).toEqual(['z1']);
    expect(mocks.triggerConsolidation).not.toHaveBeenCalled();
  });

  it('starts platform-paid consolidation at night', async () => {
    mocks.listAutoMemoryUserIds.mockResolvedValueOnce(['a', 'b']);

    await autoDispatchHandler(context({ task: 'consolidate' }));

    expect(mocks.triggerConsolidation).toHaveBeenCalledTimes(2);
    expect(mocks.triggerConsolidation).toHaveBeenCalledWith(
      'a',
      'https://app.test',
      expect.objectContaining({ automatic: true }),
    );
  });

  it('never runs for a named user who is not entitled', async () => {
    mocks.listAutoMemoryUserIds.mockResolvedValueOnce(['a', 'b']);

    await autoDispatchHandler(context({ task: 'extract', userIds: ['b', 'free-user'] }));

    expect(mocks.triggerAutoUser.mock.calls.map(([id]) => id)).toEqual(['b']);
  });

  it('starts a persona update only for the users who are due', async () => {
    mocks.listAutoMemoryUserIds.mockResolvedValueOnce(['a', 'b', 'c']);
    mocks.filterMemoryEnabledUserIds.mockResolvedValueOnce(['a', 'b']);
    mocks.filterPersonaDue.mockResolvedValueOnce(['b']);

    // Without named users `force` is ignored, or one schedule would rewrite every persona.
    expect(await autoDispatchHandler(context({ force: true, task: 'persona' }))).toEqual({
      task: 'persona',
      users: 1,
    });

    expect(mocks.filterPersonaDue).toHaveBeenCalledWith({}, ['a', 'b']);
    expect(mocks.triggerAutoPersona.mock.calls).toEqual([
      ['b', 'https://app.test', expect.objectContaining({ force: false })],
    ]);
  });

  it('updates a named persona that is not due when forced', async () => {
    mocks.listAutoMemoryUserIds.mockResolvedValueOnce(['a', 'b']);

    await autoDispatchHandler(context({ force: true, task: 'persona', userIds: ['b'] }));

    expect(mocks.filterPersonaDue).not.toHaveBeenCalled();
    expect(mocks.triggerAutoPersona.mock.calls).toEqual([
      ['b', 'https://app.test', expect.objectContaining({ force: true })],
    ]);
  });

  it('starts nothing for an unknown task or when an operator disabled it', async () => {
    expect(await autoDispatchHandler(context({ task: 'other' }))).toMatchObject({ users: 0 });
    mocks.checkGuard.mockResolvedValue(blocked);
    expect(await autoDispatchHandler(context({ task: 'extract' }))).toEqual({ skipped: true });

    expect(mocks.listAutoMemoryUserIds).not.toHaveBeenCalled();
  });
});

describe('autoProcessUserHandler', () => {
  const topics = [
    { id: 't1', lastMessageAt: '2026-12-20T10:00:00.000Z' },
    { id: 't2', lastMessageAt: '2026-12-20T09:00:00.000Z' },
    { id: 't3', lastMessageAt: '2026-12-20T08:00:00.000Z' },
  ];

  it('goes on after a conversation fails and adds up the results', async () => {
    mocks.listTopics.mockResolvedValue(topics);
    mocks.processTopic
      .mockResolvedValueOnce({ error: 'x', status: 'failed' })
      .mockResolvedValueOnce({ created: 2, status: 'completed', updated: 1 })
      .mockResolvedValueOnce({ status: 'skipped' });

    expect(await autoProcessUserHandler(context({ userId: 'u' }))).toEqual({
      created: 2,
      failed: 1,
      topics: 3,
      updated: 1,
    });
    // Every conversation is claimed with the time the list was made, not the time it is reached.
    const listedAt = mocks.listTopics.mock.calls[0][0];
    for (const call of mocks.processTopic.mock.calls) expect(call[1]).toEqual(listedAt);
  });

  it('stops between conversations when an operator disables it', async () => {
    mocks.listTopics.mockResolvedValue(topics);
    mocks.processTopic.mockResolvedValue({ created: 0, status: 'completed', updated: 0 });
    mocks.checkGuard
      .mockResolvedValueOnce({ result: true })
      .mockResolvedValueOnce({ result: true })
      .mockResolvedValueOnce(blocked);

    expect(await autoProcessUserHandler(context({ userId: 'u' }))).toEqual({ skipped: true });
    expect(mocks.processTopic).toHaveBeenCalledTimes(1);
  });
});

describe('autoUpdatePersonaHandler', () => {
  it('updates one persona, unless an operator disabled it or no user is named', async () => {
    mocks.updatePersona.mockResolvedValue({ status: 'completed', version: 2 });

    expect(await autoUpdatePersonaHandler(context({ force: true, userId: 'u' }))).toEqual({
      status: 'completed',
      version: 2,
    });
    expect(mocks.updatePersona).toHaveBeenCalledWith({ force: true });

    expect(await autoUpdatePersonaHandler(context({}))).toMatchObject({ status: 'failed' });
    mocks.checkGuard.mockResolvedValue(blocked);
    expect(await autoUpdatePersonaHandler(context({ userId: 'u' }))).toEqual({ skipped: true });
    expect(mocks.updatePersona).toHaveBeenCalledTimes(1);
  });
});
