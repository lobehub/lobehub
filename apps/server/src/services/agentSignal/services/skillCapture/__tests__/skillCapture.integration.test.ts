// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  agents,
  messagePlugins,
  messages,
  topics,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cleanupTestUser,
  createTestUser,
} from '@/server/routers/lambda/__tests__/integration/setup';

import { SkillCaptureService } from '../index';
import { resetSameJobVerdictCache } from '../sameJob';
import { SKILL_CAPTURE_MAX_CANDIDATE_TOPICS } from '../workflow';

const mocks = vi.hoisted(() => ({
  acquireBudget: vi.fn(async () => ({ allowed: true })),
  decide: vi.fn(),
  enqueueSelfIterationRun: vi.fn(async () => ({ operationId: 'op-skill', topicId: 'tpc-run' })),
}));

vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: class {
    decide = mocks.decide;
  },
}));
vi.mock('../../../budget', () => ({
  acquireAgentSignalDailyBudget: mocks.acquireBudget,
  describeBudgetDenial: () => 'budget',
}));
vi.mock('../../selfIteration/dispatch/enqueueSelfIterationRun', () => ({
  enqueueSelfIterationRun: mocks.enqueueSelfIterationRun,
}));

const WORKFLOW = [
  ['lobe-web-browsing', 'search'],
  ['excel', 'read'],
  ['excel', 'write'],
] as const;

describe('SkillCaptureService', () => {
  let db: LobeChatDatabase;
  let userId: string;
  let strangerId: string;
  let agentId: string;
  let otherAgentId: string;
  let seq = 0;

  /** Seeds one topic: a user request, then per tool an assistant call and its result. */
  const seedTopic = async (
    topicId: string,
    tools: readonly (readonly [string, string])[],
    options: { agent?: string; repeat?: number; request?: string; title?: string } = {},
  ) => {
    const agent = options.agent ?? agentId;
    await db.insert(topics).values({
      agentId: agent,
      id: topicId,
      title: options.title ?? topicId,
      userId,
    });
    const base = Date.now() - 60_000;
    const at = () => new Date(base + seq++ * 10);

    await db.insert(messages).values({
      agentId: agent,
      content: options.request ?? `run the daily report (${topicId})`,
      createdAt: at(),
      id: `${topicId}-u`,
      role: 'user',
      topicId,
      userId,
    });

    for (let round = 0; round < (options.repeat ?? 1); round += 1) {
      for (const [index, [identifier, apiName]] of tools.entries()) {
        const callId = `${topicId}-a${round}-${index}`;
        await db.insert(messages).values({
          agentId: agent,
          content: '',
          createdAt: at(),
          id: callId,
          role: 'assistant',
          tools: [{ apiName, arguments: '{"q":"x"}', id: `call-${callId}`, identifier }],
          topicId,
          userId,
        });
        await db.insert(messages).values({
          agentId: agent,
          content: `result of ${identifier}/${apiName}`,
          createdAt: at(),
          id: `${callId}-t`,
          role: 'tool',
          topicId,
          userId,
        });
        await db
          .insert(messagePlugins)
          .values({ apiName, id: `${callId}-t`, identifier, toolCallId: `call-${callId}`, userId });
      }
    }

    await db.insert(messages).values({
      agentId: agent,
      content: 'Report sent.',
      createdAt: at(),
      id: `${topicId}-final`,
      role: 'assistant',
      topicId,
      userId,
    });
  };

  beforeEach(async () => {
    db = await getTestDB();
    userId = await createTestUser(db);
    strangerId = await createTestUser(db);
    const [agent, other] = await db
      .insert(agents)
      .values([
        { slug: `a-${userId}`, title: 'Reporter', userId },
        { slug: `b-${userId}`, title: 'Other', userId },
      ])
      .returning();
    agentId = agent.id;
    otherAgentId = other.id;
    mocks.enqueueSelfIterationRun.mockClear();
    mocks.acquireBudget.mockClear().mockResolvedValue({ allowed: true });
    resetSameJobVerdictCache();
    // The judge says yes to every conversation about the daily report.
    mocks.decide.mockReset().mockImplementation(async ({ questions, state }) => ({
      answers: Object.fromEntries(
        Object.keys(questions).map((key) => {
          const block = (state as string).split(`会话 ${key}\n`)[1].split('\n\n')[0];
          return [
            key,
            { probability: block.includes('daily report') ? 0.95 : 0.05, type: 'boolean' },
          ];
        }),
      ),
      model: 'jev',
    }));
  });

  afterEach(async () => {
    // Operation rows outlive their user.
    await db.delete(agentOperations).where(eq(agentOperations.id, 'op-skill'));
    await cleanupTestUser(db, userId);
    await cleanupTestUser(db, strangerId);
  });

  describe('SkillCaptureService', () => {
    it('offers the entry once the same workflow ran in three topics of the agent', async () => {
      await seedTopic('t1', WORKFLOW);
      await seedTopic('t2', WORKFLOW);
      // The same tools under another agent do not count.
      await seedTopic('t-other', WORKFLOW, { agent: otherAgentId });

      const service = new SkillCaptureService(db, userId);
      expect(await service.getSuggestion(agentId, 't2')).toMatchObject({
        eligible: false,
      });
      // Two topics cannot reach the threshold, so nothing is asked.
      expect(mocks.decide).not.toHaveBeenCalled();

      await seedTopic('t3', WORKFLOW);
      expect(await service.getSuggestion(agentId, 't3')).toMatchObject({
        eligible: true,
        topicCount: 3,
        tools: expect.arrayContaining(['excel/read', 'excel/write']),
      });
    });

    it('starts one visible sub-agent run in a thread of the topic, and hides the entry afterwards', async () => {
      await seedTopic('t1', WORKFLOW);
      await seedTopic('t2', WORKFLOW);
      await seedTopic('t3', WORKFLOW);
      mocks.enqueueSelfIterationRun.mockResolvedValueOnce({
        operationId: 'op-skill',
        threadId: 'thd-skill',
        topicId: 't3',
      } as never);
      const service = new SkillCaptureService(db, userId);

      const state = await service.capture(agentId, 't3');
      // A double click returns the running state without a second run.
      await service.capture(agentId, 't3');

      // The UI opens this thread beside the conversation.
      expect(state).toMatchObject({
        operationId: 'op-skill',
        sourceMessageId: 't3-final',
        status: 'running',
        threadId: 'thd-skill',
      });
      expect(mocks.enqueueSelfIterationRun).toHaveBeenCalledOnce();
      const [dispatched] = mocks.enqueueSelfIterationRun.mock.calls[0] as unknown as [
        Record<string, any>,
      ];
      expect(dispatched).toMatchObject({
        agentId,
        marker: {
          agentId,
          anchorMessageId: 't3-final',
          kind: 'skill',
          topicId: 't3',
          trigger: 'user',
        },
        // DeepSeek flash, passed explicitly over the agent row's stored model.
        model: 'deepseek-flash',
        slug: 'skill-curator',
        // Visible: a thread in the user's topic under the last reply, not a hidden topic.
        sourceMessageId: 't3-final',
        threadTitle: 'Save as skill',
        topicId: 't3',
      });
      // The run reads its sources with `lh topic view`.
      expect(dispatched.prompt).toContain('`lh topic view t3`');
      expect(dispatched.prompt).toContain('`lh topic view t2`');

      // The workflow is handled: neither this topic nor a sibling offers it again.
      expect(await service.getSuggestion(agentId, 't3')).toMatchObject({
        eligible: false,
        state: { status: 'running' },
      });
      await seedTopic('t4', WORKFLOW);
      expect((await service.getSuggestion(agentId, 't4')).eligible).toBe(false);

      await service.recordCompletion({
        artifacts: [],
        marker: { agentId, kind: 'skill', topicId: 't3', trigger: 'user' },
        mutations: [
          {
            apiName: 'createSkillIfAbsent',
            data: {
              skillDocumentId: 'skill-doc-1',
              target: { id: 'skill-doc-1', title: 'Daily report' },
            },
            kind: 'mutation',
          },
        ],
        userId,
      });
      const [row] = await db.select().from(topics).where(eq(topics.id, 't3'));
      expect(row.metadata?.skillCapture).toMatchObject({
        skillDocumentId: 'skill-doc-1',
        skillTitle: 'Daily report',
        status: 'done',
      });
    });

    /**
     * ROOT CAUSE: a run that errors emits `agent.execution.failed`, which records nothing, so
     * the entry stayed `running` forever and could not be retried.
     */
    it.each(['error', 'abandoned', 'interrupted'] as const)(
      'reads a run that ended as %s as failed, and lets the user retry it',
      async (status) => {
        await seedTopic('t1', WORKFLOW);
        await db.insert(agentOperations).values({ id: 'op-skill', status: 'running', userId });
        const service = new SkillCaptureService(db, userId);

        await service.capture(agentId, 't1');
        expect((await service.getSuggestion(agentId, 't1')).state?.status).toBe('running');

        await db.update(agentOperations).set({ status }).where(eq(agentOperations.id, 'op-skill'));
        expect((await service.getSuggestion(agentId, 't1')).state?.status).toBe('failed');

        await service.capture(agentId, 't1');
        expect(mocks.enqueueSelfIterationRun).toHaveBeenCalledTimes(2);
      },
    );

    it('records a pause as nothing, and a run cut short without a skill as failed', async () => {
      await seedTopic('t1', WORKFLOW);
      const service = new SkillCaptureService(db, userId);
      await service.capture(agentId, 't1');
      const completion = {
        artifacts: [],
        marker: { agentId, kind: 'skill' as const, topicId: 't1', trigger: 'user' as const },
        mutations: [],
        userId,
      };
      const readStatus = async () =>
        (await db.select().from(topics).where(eq(topics.id, 't1')))[0].metadata?.skillCapture
          ?.status;

      await service.recordCompletion(completion, 'waiting_for_async_tool');
      expect(await readStatus()).toBe('running');

      await service.recordCompletion(completion, 'interrupted');
      expect(await readStatus()).toBe('failed');
    });

    it('counts a conversation that names the agent on its messages only', async () => {
      for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);
      await db.update(topics).set({ agentId: null }).where(eq(topics.id, 't1'));

      expect(await new SkillCaptureService(db, userId).getSuggestion(agentId, 't3')).toMatchObject({
        eligible: true,
        topicCount: 3,
      });
    });

    it('looks past a page of recent conversations that used no tools', async () => {
      for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);
      await db
        .update(topics)
        .set({ updatedAt: new Date(Date.now() - 60 * 60_000) })
        .where(inArray(topics.id, ['t1', 't2', 't3']));
      await db.insert(topics).values(
        Array.from({ length: SKILL_CAPTURE_MAX_CANDIDATE_TOPICS + 1 }, (_, index) => ({
          agentId,
          id: `chat-${index}`,
          userId,
        })),
      );

      expect(await new SkillCaptureService(db, userId).getSuggestion(agentId, 't3')).toMatchObject({
        eligible: true,
        topicCount: 3,
      });
    });

    /**
     * ROOT CAUSE: the lookup read every message the agent got in the lookback window, up to half a
     * minute for a busy agent, each time a reply finished.
     */
    it('reads the tool calls of the recent conversations only', async () => {
      for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);
      const service = new SkillCaptureService(db, userId);
      const read = vi.spyOn(
        service as unknown as {
          listWorkflows: (agentId: string, options: { topicIds?: string[] }) => Promise<unknown>;
        },
        'listWorkflows',
      );

      await service.getSuggestion(agentId, 't3');

      const reads = read.mock.calls.map(([, { topicIds }]) => topicIds?.toSorted());
      expect(reads).toEqual([['t3'], ['t1', 't2', 't3']]);
    });

    it('dismissing hides the entry for the workflow', async () => {
      await seedTopic('t1', WORKFLOW);
      await seedTopic('t2', WORKFLOW);
      await seedTopic('t3', WORKFLOW);
      const service = new SkillCaptureService(db, userId);

      await service.dismiss(agentId, 't3');

      expect(await service.getSuggestion(agentId, 't3')).toMatchObject({
        eligible: false,
        state: { status: 'dismissed' },
      });
      expect(mocks.enqueueSelfIterationRun).not.toHaveBeenCalled();
    });

    /**
     * ROOT CAUSE: the entry compared tool names only. Agents do unrelated work with the same few
     * general tools, so three different jobs were offered as one workflow.
     */
    it('does not offer unrelated jobs that happen to use the same tools', async () => {
      await seedTopic('t1', WORKFLOW, { request: 'which SKUs are low on stock?' });
      await seedTopic('t2', WORKFLOW, { request: 'compare three suppliers' });
      await seedTopic('t3', WORKFLOW);

      const service = new SkillCaptureService(db, userId);
      expect((await service.getSuggestion(agentId, 't3')).eligible).toBe(false);
      expect(mocks.decide).toHaveBeenCalledOnce();

      // The verdict is reused until the conversations compared change.
      await service.getSuggestion(agentId, 't3');
      expect(mocks.decide).toHaveBeenCalledOnce();
    });

    it('recognises the same job done with a different set of tools', async () => {
      await seedTopic('t1', [WORKFLOW[0], ['lobe-message', 'sendMessage']], { repeat: 2 });
      await seedTopic('t2', [WORKFLOW[1], ['lobe-message', 'sendMessage']], { repeat: 2 });
      await seedTopic('t3', WORKFLOW);

      expect(await new SkillCaptureService(db, userId).getSuggestion(agentId, 't3')).toMatchObject({
        eligible: true,
        topicCount: 3,
      });
    });

    it('falls back to comparing tools for the entry when no decision model answers', async () => {
      mocks.decide.mockRejectedValue(new Error('no provider'));
      for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);

      expect(
        (await new SkillCaptureService(db, userId).getSuggestion(agentId, 't3')).eligible,
      ).toBe(true);
    });

    it('reads what the user typed, not the bot envelope or the message they replied to', async () => {
      await seedTopic('t1', WORKFLOW);
      await seedTopic('t2', WORKFLOW, {
        request:
          '<speaker id="ou_1" username="ou_1" />\n<referenced_message sender="cli">secret quote</referenced_message>\nrun the daily report again',
      });
      await seedTopic('t3', WORKFLOW);

      await new SkillCaptureService(db, userId).getSuggestion(agentId, 't3');

      const { state } = mocks.decide.mock.calls[0][0];
      expect(state).toContain('用户的要求：run the daily report again');
      expect(state).not.toContain('secret quote');
      expect(state).not.toContain('ou_1');
    });

    describe('captureNightly', () => {
      const since = () => new Date(Date.now() - 24 * 60 * 60_000);

      it('starts one background run for the repeated job, and only once', async () => {
        for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);
        const service = new SkillCaptureService(db, userId);

        const state = await service.captureNightly(agentId, { since: since() });

        expect(state).toMatchObject({ status: 'running', trigger: 'nightly-review' });
        expect(mocks.enqueueSelfIterationRun).toHaveBeenCalledOnce();
        const [dispatched] = mocks.enqueueSelfIterationRun.mock.calls[0] as unknown as [
          Record<string, any>,
        ];
        expect(dispatched).toMatchObject({
          marker: { agentId, kind: 'skill', topicId: 't3', trigger: 'nightly-review' },
          slug: 'skill-curator',
        });
        // In a hidden topic of its own, not a thread in the user's conversation.
        expect(dispatched.topicId).toBeUndefined();
        expect(dispatched.prompt).toContain('`lh topic view t3`');
        expect(dispatched.prompt).toContain('The user did not ask for this run');

        // The next night finds the job handled.
        await seedTopic('t4', WORKFLOW);
        expect(await service.captureNightly(agentId, { since: since() })).toBeUndefined();
        expect(mocks.enqueueSelfIterationRun).toHaveBeenCalledOnce();
      });

      it('respects a job the user dismissed', async () => {
        for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);
        const service = new SkillCaptureService(db, userId);
        await service.dismiss(agentId, 't2');

        expect(await service.captureNightly(agentId, { since: since() })).toBeUndefined();
        expect(mocks.enqueueSelfIterationRun).not.toHaveBeenCalled();
      });

      it('writes nothing on tools alone when no decision model answers', async () => {
        mocks.decide.mockRejectedValue(new Error('no provider'));
        for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);

        expect(
          await new SkillCaptureService(db, userId).captureNightly(agentId, { since: since() }),
        ).toBeUndefined();
        expect(mocks.enqueueSelfIterationRun).not.toHaveBeenCalled();
      });

      it('stops at the daily budget', async () => {
        mocks.acquireBudget.mockResolvedValue({ allowed: false });
        for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);

        expect(
          await new SkillCaptureService(db, userId).captureNightly(agentId, { since: since() }),
        ).toBeUndefined();
        expect(mocks.enqueueSelfIterationRun).not.toHaveBeenCalled();
      });

      it('leaves CLI agents alone: their tools are not LobeHub skills', async () => {
        await db
          .update(agents)
          .set({ agencyConfig: { heterogeneousProvider: { type: 'claude-code' } } as never })
          .where(eq(agents.id, agentId));
        for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);

        expect(
          await new SkillCaptureService(db, userId).captureNightly(agentId, { since: since() }),
        ).toBeUndefined();
        expect(mocks.decide).not.toHaveBeenCalled();
      });

      it('shows the saved skill in the conversation, and stays quiet when it saved nothing', async () => {
        for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);
        const service = new SkillCaptureService(db, userId);
        await service.captureNightly(agentId, { since: since() });
        const completion = (mutations: never[]) => ({
          artifacts: [],
          marker: {
            agentId,
            kind: 'skill' as const,
            topicId: 't3',
            trigger: 'nightly-review' as const,
          },
          mutations,
          userId,
        });

        await service.recordCompletion(completion([]), 'done');
        const quiet = await service.getSuggestion(agentId, 't3');
        expect(quiet.eligible).toBe(false);
        expect(quiet.state).toBeUndefined();

        await db
          .update(topics)
          .set({
            metadata: {
              skillCapture: {
                at: new Date().toISOString(),
                skillDocumentId: 'skill-doc-1',
                skillTitle: 'Daily report',
                status: 'done',
                toolKeys: [],
                trigger: 'nightly-review',
              },
            },
          })
          .where(eq(topics.id, 't3'));
        expect((await service.getSuggestion(agentId, 't3')).state).toMatchObject({
          skillTitle: 'Daily report',
          status: 'done',
        });
      });

      it('lets the user save the job after a nightly run failed', async () => {
        for (const id of ['t1', 't2', 't3']) await seedTopic(id, WORKFLOW);
        await db.insert(agentOperations).values({ id: 'op-skill', status: 'running', userId });
        const service = new SkillCaptureService(db, userId);
        await service.captureNightly(agentId, { since: since() });
        await db
          .update(agentOperations)
          .set({ status: 'error' })
          .where(eq(agentOperations.id, 'op-skill'));

        // Not shown as the user's failure: the entry is offered as if untried.
        expect(await service.getSuggestion(agentId, 't3')).toMatchObject({ eligible: true });
        expect(await service.capture(agentId, 't3')).toMatchObject({ status: 'running' });
        expect(mocks.enqueueSelfIterationRun).toHaveBeenCalledTimes(2);
      });
    });

    it('rejects an agent the caller cannot use', async () => {
      await seedTopic('t1', WORKFLOW);

      await expect(
        new SkillCaptureService(db, strangerId).getSuggestion(agentId, 't1'),
      ).rejects.toThrow();
    });
  });
});
