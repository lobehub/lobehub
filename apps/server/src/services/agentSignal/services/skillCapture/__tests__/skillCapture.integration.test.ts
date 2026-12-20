// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, messagePlugins, messages, topics } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cleanupTestUser,
  createTestUser,
} from '@/server/routers/lambda/__tests__/integration/setup';

import { SkillCaptureService } from '../index';
import { readTopicTrajectory } from '../trajectory';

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

describe('SkillCaptureService + readTopicTrajectory', () => {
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
    await cleanupTestUser(db, userId);
    await cleanupTestUser(db, strangerId);
  });

  describe('readTopicTrajectory', () => {
    /**
     * ROOT CAUSE: synthesis read only the first 40 messages of a turn. The reader pages to the
     * end, so a long run's last steps and final reply are reachable.
     */
    it('pages through a long run to its final reply, with an overview on the first page', async () => {
      await seedTopic('t-long', WORKFLOW, { repeat: 20 }); // 1 + 120 + 1 messages

      const scope = { agentId, userId };
      const first = await readTopicTrajectory(db, scope, { topicId: 't-long' });
      expect(first?.overview).toMatchObject({ totalMessages: 122, totalToolCalls: 60 });
      expect(first?.overview?.tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(['excel/read', 'excel/write', 'lobe-web-browsing/search']),
      );
      expect(first?.messages[0]).toMatchObject({ role: 'user' });
      expect(first?.messages[1].toolCalls?.[0]).toMatchObject({ name: 'lobe-web-browsing/search' });
      expect(first?.messages[2]).toMatchObject({
        role: 'tool',
        toolName: 'lobe-web-browsing/search',
      });

      const seen = [...(first?.messages ?? [])];
      let cursor = first?.nextCursor ?? null;
      while (cursor !== null) {
        const page = await readTopicTrajectory(db, scope, { cursor, topicId: 't-long' });
        expect(page?.overview).toBeUndefined();
        seen.push(...(page?.messages ?? []));
        cursor = page?.nextCursor ?? null;
      }

      expect(seen).toHaveLength(122);
      expect(seen.at(-1)).toMatchObject({ content: 'Report sent.', id: 't-long-final' });
    });

    it('limits the range to one turn when given since/until messages', async () => {
      await seedTopic('t-turn', WORKFLOW);

      const page = await readTopicTrajectory(
        db,
        { agentId, userId },
        { sinceMessageId: 't-turn-a0-1', topicId: 't-turn', untilMessageId: 't-turn-a0-2' },
      );

      expect(page?.messages.map((message) => message.id)).toEqual([
        't-turn-a0-1',
        't-turn-a0-1-t',
        't-turn-a0-2',
      ]);
    });

    it("refuses another agent's or another user's topic", async () => {
      await seedTopic('t-other-agent', WORKFLOW, { agent: otherAgentId });

      expect(
        await readTopicTrajectory(db, { agentId, userId }, { topicId: 't-other-agent' }),
      ).toBeUndefined();
      expect(
        await readTopicTrajectory(
          db,
          { agentId: otherAgentId, userId: strangerId },
          { topicId: 't-other-agent' },
        ),
      ).toBeUndefined();
    });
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

    it('starts one run in its own topic over the full sources, and hides the entry afterwards', async () => {
      await seedTopic('t1', WORKFLOW);
      await seedTopic('t2', WORKFLOW);
      await seedTopic('t3', WORKFLOW);
      const service = new SkillCaptureService(db, userId);

      const state = await service.capture(agentId, 't3');
      // A double click returns the running state without a second run.
      await service.capture(agentId, 't3');

      expect(state).toMatchObject({ operationId: 'op-skill', status: 'running' });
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
        slug: 'skill-management',
      });
      // Own topic: neither the user's topic nor an isolation thread.
      expect(dispatched.topicId).toBeUndefined();
      expect(dispatched.sourceMessageId).toBeUndefined();
      expect(dispatched.prompt).toContain('topicId=t3');
      expect(dispatched.prompt).toContain('readTopicTrajectory');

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
