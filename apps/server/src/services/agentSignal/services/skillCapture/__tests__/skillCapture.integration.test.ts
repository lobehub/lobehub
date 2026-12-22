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
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cleanupTestUser,
  createTestUser,
} from '@/server/routers/lambda/__tests__/integration/setup';

import { SkillCaptureService } from '../index';

const mocks = vi.hoisted(() => ({
  enqueueSelfIterationRun: vi.fn(async () => ({ operationId: 'op-skill', topicId: 'tpc-run' })),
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
    options: { agent?: string; repeat?: number } = {},
  ) => {
    const agent = options.agent ?? agentId;
    await db.insert(topics).values({ agentId: agent, id: topicId, title: topicId, userId });
    const base = Date.now() - 60_000;
    const at = () => new Date(base + seq++ * 10);

    await db.insert(messages).values({
      agentId: agent,
      content: `run the daily report (${topicId})`,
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
        topicCount: 2,
      });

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

    it('rejects an agent the caller cannot use', async () => {
      await seedTopic('t1', WORKFLOW);

      await expect(
        new SkillCaptureService(db, strangerId).getSuggestion(agentId, 't1'),
      ).rejects.toThrow();
    });
  });
});
