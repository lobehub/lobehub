// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { requestSkillCuration } from '../requestSkillCuration';

const mocks = vi.hoisted(() => ({
  acquireBudget: vi.fn(),
  dispatch: vi.fn(),
  knownTopics: [] as string[],
}));

vi.mock('../../../../budget', () => ({
  acquireAgentSignalDailyBudget: mocks.acquireBudget,
  describeBudgetDenial: () => 'Daily budget exceeded.',
}));
vi.mock('../../../../policies/analyzeIntent/actions/skillManagement', () => ({
  dispatchSkillManagementRun: mocks.dispatch,
}));

const db = {
  selectDistinct: () => ({
    from: () => ({
      innerJoin: () => ({ where: async () => mocks.knownTopics.map((id) => ({ id })) }),
    }),
  }),
} as never;
const deps = { agentId: 'agent-1', db, sourceId: 'nightly:1', userId: 'user-1' };

beforeEach(() => {
  mocks.knownTopics = ['topic-1', 'topic-2'];
  mocks.acquireBudget.mockReset().mockResolvedValue({ allowed: true });
  mocks.dispatch.mockReset().mockResolvedValue({ operationId: 'op-1', topicId: 'tpc-run' });
});

describe('requestSkillCuration', () => {
  it('starts a Skill Curator run on the topics that belong to the agent', async () => {
    const result = await requestSkillCuration(deps, {
      idempotencyKey: 'k1',
      job: 'The layout skill keeps 5mm margins; the user wants 1cm.',
      skillDocumentIds: ['skl_1'],
      topicIds: ['topic-1', 'invented', 'topic-1'],
    });

    expect(result).toMatchObject({ operationId: 'op-1', status: 'requested' });
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-1',
        message: expect.stringContaining('the user wants 1cm'),
        skillDocumentIds: ['skl_1'],
        sourceId: 'nightly:1:skill-curation:k1',
        sources: [{ topicId: 'topic-1' }],
        topicId: 'topic-1',
        trigger: 'nightly-review',
      }),
    );
  });

  it('allows a merge of two skills without a conversation', async () => {
    mocks.knownTopics = [];

    const result = await requestSkillCuration(deps, {
      idempotencyKey: 'k2',
      job: 'Same job twice.',
      skillDocumentIds: ['skl_1', 'skl_2'],
      topicIds: [],
    });

    expect(result.status).toBe('requested');
    expect(mocks.dispatch.mock.calls[0][0].sources).toBeUndefined();
  });

  it.each([
    ['no job', { topicIds: ['topic-1'] }],
    ['no topic of this agent', { job: 'x', topicIds: ['invented'] }],
  ])('refuses a request with %s, without spending the budget', async (_, input) => {
    if (input.topicIds[0] === 'invented') mocks.knownTopics = [];

    expect((await requestSkillCuration(deps, input)).status).toBe('skipped_unsupported');
    expect(mocks.acquireBudget).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('stops at the daily budget', async () => {
    mocks.acquireBudget.mockResolvedValue({ allowed: false });

    expect(await requestSkillCuration(deps, { job: 'x', topicIds: ['topic-1'] })).toEqual({
      status: 'skipped_unsupported',
      summary: 'Daily budget exceeded.',
    });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});
