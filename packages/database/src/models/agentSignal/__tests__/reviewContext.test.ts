// @vitest-environment node
import { INBOX_SESSION_ID } from '@lobechat/const';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agentDocuments,
  agentOperations,
  agents,
  documents,
  messagePlugins,
  messages,
  operationAnalyses,
  topics,
  userMemories,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentSignalReviewContextModel } from '../reviewContext';

const createReviewAgents = (agentId: string, userId: string) => [
  {
    chatConfig: { selfIteration: { enabled: true } },
    id: agentId,
    title: 'Review Context Agent',
    userId,
  },
];

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-signal-review-context-user';
const agentId = 'agent-signal-review-context-agent';
const topicId = 'agent-signal-review-context-topic';

beforeEach(async () => {
  await serverDB.delete(users);
});

describe('AgentSignalReviewContextModel', () => {
  describe('listFeedbackActivity', () => {
    it("lists this agent's judged turns inside the window, newest first", async () => {
      const otherAgentId = 'agent-signal-review-context-other';
      await serverDB.insert(users).values({ id: userId });
      await serverDB
        .insert(agents)
        .values([
          ...createReviewAgents(agentId, userId),
          ...createReviewAgents(otherAgentId, userId),
        ]);
      await serverDB.insert(topics).values({ id: topicId, title: 'Layout', userId });
      const at = (hour: number) => new Date(Date.UTC(2026, 11, 22, hour));
      const seed = async (
        id: string,
        values: Partial<typeof operationAnalyses.$inferInsert>,
        updatedAt: Date,
      ) => {
        await serverDB.insert(agentOperations).values({ id, status: 'done', userId });
        await serverDB
          .insert(operationAnalyses)
          .values({ agentId, operationId: id, topicId, updatedAt, userId, ...values });
      };
      await seed('op-fb-1', { result: 'not_satisfied', triggerMessageId: 'msg-1' }, at(9));
      await seed('op-fb-2', { fault: 'tool', result: 'not_satisfied' }, at(10));
      // Classified but never judged, another agent's, and outside the window.
      await seed('op-fb-3', { category: 'design' }, at(10));
      await seed('op-fb-4', { agentId: otherAgentId, result: 'satisfied' }, at(10));
      await seed('op-fb-5', { result: 'satisfied' }, at(20));

      const rows = await new AgentSignalReviewContextModel(serverDB, userId).listFeedbackActivity({
        agentId,
        windowEnd: at(12),
        windowStart: at(0),
      });

      expect(rows).toEqual([
        expect.objectContaining({ fault: 'tool', result: 'not_satisfied', topicId }),
        expect.objectContaining({ fault: null, triggerMessageId: 'msg-1' }),
      ]);
      await serverDB.delete(agentOperations);
    });
  });

  describe('canAgentRunSelfIteration', () => {
    /**
     * @example
     * await expect(model.canAgentRunSelfIteration('agent-signal-review-context-inbox')).resolves.toBe(true).
     */
    it('allows inbox Lobe AI even when virtual and selfIteration chat config is absent', async () => {
      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values({
        id: 'agent-signal-review-context-inbox',
        slug: INBOX_SESSION_ID,
        title: 'Lobe AI',
        userId,
        virtual: true,
      });

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      await expect(
        model.canAgentRunSelfIteration('agent-signal-review-context-inbox'),
      ).resolves.toBe(true);
    });

    /**
     * Labs → Self-evolving is the only control; legacy per-agent values are ignored.
     */
    it('ignores legacy per-agent opt-out values on inbox Lobe AI', async () => {
      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values({
        chatConfig: { selfIteration: { enabled: false, optedOut: true } } as never,
        id: 'agent-signal-review-context-inbox-off',
        slug: INBOX_SESSION_ID,
        title: 'Lobe AI',
        userId,
        virtual: true,
      });

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      await expect(
        model.canAgentRunSelfIteration('agent-signal-review-context-inbox-off'),
      ).resolves.toBe(true);
    });

    /**
     * @example
     * await expect(model.canAgentRunSelfIteration('agent-signal-review-context-task')).resolves.toBe(false).
     */
    it('does not allow non-inbox virtual agents without selfIteration chat config', async () => {
      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values({
        id: 'agent-signal-review-context-task',
        slug: 'task-agent',
        title: 'Task Agent',
        userId,
        virtual: true,
      });

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      await expect(
        model.canAgentRunSelfIteration('agent-signal-review-context-task'),
      ).resolves.toBe(false);
    });

    it('allows every owned non-virtual agent, ignoring legacy selfIteration.enabled', async () => {
      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values([
        {
          chatConfig: { selfIteration: { enabled: true } },
          id: 'agent-signal-review-context-enabled',
          slug: 'custom-agent',
          title: 'Custom enabled',
          userId,
        },
        {
          chatConfig: { selfIteration: { enabled: false } },
          id: 'agent-signal-review-context-disabled',
          slug: 'custom-disabled',
          title: 'Custom disabled',
          userId,
        },
        {
          id: 'agent-signal-review-context-implicit',
          slug: 'custom-implicit',
          title: 'Custom implicit',
          userId,
        },
      ]);

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      for (const id of [
        'agent-signal-review-context-enabled',
        'agent-signal-review-context-disabled',
        'agent-signal-review-context-implicit',
      ]) {
        await expect(model.canAgentRunSelfIteration(id)).resolves.toBe(true);
      }
    });
  });

  describe('listToolActivity', () => {
    it('groups tool activity by identifier and api name with clipped samples', async () => {
      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values(createReviewAgents(agentId, userId));
      await serverDB.insert(topics).values({
        agentId,
        id: topicId,
        title: 'Tool activity topic',
        userId,
      });
      await serverDB.insert(messages).values([
        {
          agentId,
          content: 'created document',
          createdAt: new Date('2026-05-03T12:00:00.000Z'),
          id: 'agent-signal-review-context-tool-1',
          role: 'assistant',
          topicId,
          userId,
        },
        {
          agentId,
          content: 'document tool failed',
          createdAt: new Date('2026-05-03T13:00:00.000Z'),
          id: 'agent-signal-review-context-tool-2',
          role: 'assistant',
          topicId,
          userId,
        },
        {
          agentId,
          content: 'outside window',
          createdAt: new Date('2026-05-04T13:00:00.000Z'),
          id: 'agent-signal-review-context-tool-outside',
          role: 'assistant',
          topicId,
          userId,
        },
      ]);
      await serverDB.insert(messagePlugins).values([
        {
          apiName: 'createDocument',
          arguments: '{"title":"Release Skill"}',
          id: 'agent-signal-review-context-tool-1',
          identifier: 'lobe-agent-documents',
          toolCallId: 'tool-call-review-context-1',
          userId,
        },
        {
          apiName: 'createDocument',
          arguments: '{"title":"Release Skill"}',
          error: { message: 'timeout while creating document' },
          id: 'agent-signal-review-context-tool-2',
          identifier: 'lobe-agent-documents',
          toolCallId: 'tool-call-review-context-2',
          userId,
        },
        {
          apiName: 'createDocument',
          arguments: '{"title":"Outside"}',
          id: 'agent-signal-review-context-tool-outside',
          identifier: 'lobe-agent-documents',
          toolCallId: 'tool-call-review-context-outside',
          userId,
        },
      ]);

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      const result = await model.listToolActivity({
        agentId,
        windowEnd: new Date('2026-05-03T23:59:59.999Z'),
        windowStart: new Date('2026-05-03T00:00:00.000Z'),
      });

      expect(result).toEqual([
        expect.objectContaining({
          apiName: 'createDocument',
          failedCount: 1,
          identifier: 'lobe-agent-documents',
          messageIds: expect.arrayContaining([
            'agent-signal-review-context-tool-1',
            'agent-signal-review-context-tool-2',
          ]),
          sampleArgs: expect.arrayContaining([expect.stringContaining('Release Skill')]),
          sampleErrors: [expect.stringContaining('timeout while creating document')],
          topicIds: [topicId],
          totalCount: 2,
        }),
      ]);
    });
  });

  describe('listDocumentActivity', () => {
    it('returns review-window document activity with agent signal skill hints', async () => {
      const agentDocumentId = '00000000-0000-0000-0000-000000000101';

      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values(createReviewAgents(agentId, userId));
      await serverDB.insert(documents).values([
        {
          content: 'Reusable release workflow.',
          fileType: 'md',
          id: 'agent-signal-review-context-doc-skill',
          metadata: {
            agentSignal: {
              hintedByTool: 'lobe-agent-documents.createDocument',
              hintIsSkill: true,
            },
          },
          source: 'agent-signal',
          sourceType: 'agent-signal',
          title: 'Release workflow skill',
          totalCharCount: 26,
          totalLineCount: 1,
          userId,
        },
        {
          content: 'Outside window.',
          fileType: 'md',
          id: 'agent-signal-review-context-doc-outside',
          metadata: {
            agentSignal: {
              hintedByTool: 'lobe-agent-documents.createDocument',
              hintIsSkill: true,
            },
          },
          source: 'agent-signal',
          sourceType: 'agent-signal',
          title: 'Outside skill',
          totalCharCount: 15,
          totalLineCount: 1,
          userId,
        },
      ]);
      await serverDB.insert(agentDocuments).values([
        {
          agentId,
          documentId: 'agent-signal-review-context-doc-skill',
          id: agentDocumentId,
          updatedAt: new Date('2026-05-03T12:00:00.000Z'),
          userId,
        },
        {
          agentId,
          documentId: 'agent-signal-review-context-doc-outside',
          id: '00000000-0000-0000-0000-000000000102',
          updatedAt: new Date('2026-05-04T12:00:00.000Z'),
          userId,
        },
      ]);

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      const result = await model.listDocumentActivity({
        agentId,
        windowEnd: new Date('2026-05-03T23:59:59.999Z'),
        windowStart: new Date('2026-05-03T00:00:00.000Z'),
      });

      expect(result).toEqual([
        expect.objectContaining({
          agentDocumentId,
          documentId: 'agent-signal-review-context-doc-skill',
          hintIsSkill: true,
          title: 'Release workflow skill',
        }),
      ]);
    });
  });

  describe('listTopicActivity', () => {
    it('returns bounded failed tool and message evidence for nightly self-review', async () => {
      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values(createReviewAgents(agentId, userId));
      await serverDB.insert(topics).values({
        agentId,
        id: topicId,
        title: 'Tool failure topic',
        userId,
      });
      await serverDB.insert(messages).values([
        {
          agentId,
          content: 'assistant failed',
          createdAt: new Date('2026-05-03T12:00:00.000Z'),
          error: { message: 'model failed after tool output' },
          id: 'agent-signal-review-context-message-error',
          role: 'assistant',
          topicId,
          userId,
        },
        {
          agentId,
          content: 'tool failed',
          createdAt: new Date('2026-05-03T13:00:00.000Z'),
          id: 'agent-signal-review-context-tool-error',
          role: 'assistant',
          topicId,
          userId,
        },
      ]);
      await serverDB.insert(messagePlugins).values({
        apiName: 'search',
        error: { message: 'upstream timeout while fetching comments' },
        id: 'agent-signal-review-context-tool-error',
        identifier: 'web-search',
        toolCallId: 'tool-call-review-context',
        userId,
      });

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      const result = await model.listTopicActivity({
        agentId,
        limit: 10,
        windowEnd: new Date('2026-05-03T23:59:59.999Z'),
        windowStart: new Date('2026-05-03T00:00:00.000Z'),
      });

      expect(result).toEqual([
        expect.objectContaining({
          failedMessages: [
            {
              errorSummary: '{"message": "model failed after tool output"}',
              messageId: 'agent-signal-review-context-message-error',
            },
          ],
          failedToolCalls: [
            {
              apiName: 'search',
              errorSummary: '{"message": "upstream timeout while fetching comments"}',
              identifier: 'web-search',
              messageId: 'agent-signal-review-context-tool-error',
              toolCallId: 'tool-call-review-context',
            },
          ],
          failedToolCount: 1,
          failureCount: 1,
          topicId,
        }),
      ]);
    });

    it('keeps Channel and visitor evidence out of nightly review, tool samples and reflection', async () => {
      const visitorTopicId = 'agent-signal-review-context-visitor-topic';
      const channelTopicId = 'agent-signal-review-context-channel-topic';

      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values(createReviewAgents(agentId, userId));
      await serverDB.insert(topics).values([
        {
          agentId,
          id: topicId,
          title: 'Creator topic',
          userId,
        },
        // Agent-share visitor topic: stored under the creator's userId (billing
        // attribution) but carries a visitor senderId, so it must be excluded.
        {
          agentId,
          id: visitorTopicId,
          senderId: 'visitor-user-x',
          title: 'Visitor topic',
          userId,
        },
        // Channel run topic: carries other members' Channel content.
        {
          agentId,
          id: channelTopicId,
          historySummary: 'Another member’s request',
          trigger: 'channel',
          userId,
        },
      ]);
      await serverDB.insert(messages).values([
        {
          agentId,
          content: 'creator message',
          createdAt: new Date('2026-05-03T12:00:00.000Z'),
          id: 'agent-signal-review-context-creator-message',
          role: 'assistant',
          topicId,
          userId,
        },
        {
          agentId,
          content: 'visitor message',
          createdAt: new Date('2026-05-03T12:00:00.000Z'),
          id: 'agent-signal-review-context-visitor-message',
          role: 'assistant',
          topicId: visitorTopicId,
          userId,
        },
        {
          agentId,
          content: 'channel reply',
          createdAt: new Date('2026-05-03T12:00:00.000Z'),
          id: 'agent-signal-review-context-channel-message',
          role: 'assistant',
          topicId: channelTopicId,
          userId,
        },
      ]);

      await serverDB.insert(messagePlugins).values(
        ['channel', 'visitor'].map((source) => ({
          apiName: 'createDocument',
          arguments: JSON.stringify({ title: source }),
          id: `agent-signal-review-context-${source}-message`,
          identifier: 'lobe-agent-documents',
          toolCallId: `tool-call-${source}`,
          userId,
        })),
      );
      const model = new AgentSignalReviewContextModel(serverDB, userId);
      const reviewWindow = {
        agentId,
        windowEnd: new Date('2026-05-03T23:59:59.999Z'),
        windowStart: new Date('2026-05-03T00:00:00.000Z'),
      };
      await expect(model.listTopicActivity({ ...reviewWindow, limit: 10 })).resolves.toEqual([
        expect.objectContaining({ topicId }),
      ]);
      await expect(model.listToolActivity(reviewWindow)).resolves.toEqual([]);
      await expect(
        model.listSelfReflectionTopicActivity({ ...reviewWindow, topicId: channelTopicId }),
      ).resolves.toEqual([]);
    });
  });

  describe('listRelevantMemories', () => {
    it('returns recent memory summaries scoped to the user, newest first', async () => {
      const otherUserId = 'agent-signal-review-context-other-user';

      await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
      await serverDB.insert(userMemories).values([
        {
          id: 'agent-signal-review-context-memory-old',
          lastAccessedAt: new Date('2026-05-01T00:00:00.000Z'),
          summary: 'old memory summary',
          updatedAt: new Date('2026-05-01T00:00:00.000Z'),
          userId,
        },
        {
          id: 'agent-signal-review-context-memory-new',
          lastAccessedAt: new Date('2026-05-03T00:00:00.000Z'),
          summary: 'new memory summary',
          updatedAt: new Date('2026-05-03T00:00:00.000Z'),
          userId,
        },
        {
          id: 'agent-signal-review-context-memory-other',
          lastAccessedAt: new Date('2026-05-04T00:00:00.000Z'),
          summary: 'foreign memory summary',
          updatedAt: new Date('2026-05-04T00:00:00.000Z'),
          userId: otherUserId,
        },
      ]);

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      const result = await model.listRelevantMemories({ limit: 10 });

      expect(result).toEqual([
        expect.objectContaining({
          content: 'new memory summary',
          id: 'agent-signal-review-context-memory-new',
        }),
        expect.objectContaining({
          content: 'old memory summary',
          id: 'agent-signal-review-context-memory-old',
        }),
      ]);
    });

    it('honors the limit and falls back to title/details when summary is missing', async () => {
      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(userMemories).values([
        {
          details: 'detailed body content',
          id: 'agent-signal-review-context-memory-details',
          lastAccessedAt: new Date('2026-05-05T00:00:00.000Z'),
          updatedAt: new Date('2026-05-05T00:00:00.000Z'),
          userId,
        },
        {
          id: 'agent-signal-review-context-memory-title',
          lastAccessedAt: new Date('2026-05-04T00:00:00.000Z'),
          title: 'memory title only',
          updatedAt: new Date('2026-05-04T00:00:00.000Z'),
          userId,
        },
      ]);

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      const result = await model.listRelevantMemories({ limit: 1 });

      expect(result).toEqual([
        expect.objectContaining({
          content: 'detailed body content',
          id: 'agent-signal-review-context-memory-details',
        }),
      ]);
    });

    it('returns an empty list when the user has no memories', async () => {
      await serverDB.insert(users).values({ id: userId });

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      await expect(model.listRelevantMemories({ limit: 10 })).resolves.toEqual([]);
    });
  });

  describe('listSelfReflectionTopicActivity', () => {
    it('returns scoped failed evidence for a single topic and agent', async () => {
      const otherTopicId = 'agent-signal-review-context-other-topic';

      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values(createReviewAgents(agentId, userId));
      await serverDB.insert(topics).values([
        {
          agentId,
          id: topicId,
          title: 'Self reflection topic',
          userId,
        },
        {
          agentId,
          id: otherTopicId,
          title: 'Other topic',
          userId,
        },
      ]);
      await serverDB.insert(messages).values([
        {
          agentId,
          content: 'assistant failed',
          createdAt: new Date('2026-05-03T12:00:00.000Z'),
          error: { message: 'model failed mid stream' },
          id: 'agent-signal-review-context-reflection-message-error',
          role: 'assistant',
          topicId,
          userId,
        },
        {
          agentId,
          content: 'tool failed',
          createdAt: new Date('2026-05-03T13:00:00.000Z'),
          id: 'agent-signal-review-context-reflection-tool-error',
          role: 'assistant',
          topicId,
          userId,
        },
        {
          agentId,
          content: 'other topic failure ignored',
          createdAt: new Date('2026-05-03T14:00:00.000Z'),
          error: { message: 'ignored other topic error' },
          id: 'agent-signal-review-context-reflection-other-topic',
          role: 'assistant',
          topicId: otherTopicId,
          userId,
        },
      ]);
      await serverDB.insert(messagePlugins).values({
        apiName: 'search',
        error: { message: 'upstream timeout during reflection' },
        id: 'agent-signal-review-context-reflection-tool-error',
        identifier: 'web-search',
        toolCallId: 'tool-call-reflection',
        userId,
      });

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      const result = await model.listSelfReflectionTopicActivity({
        agentId,
        topicId,
        windowEnd: new Date('2026-05-03T23:59:59.999Z'),
        windowStart: new Date('2026-05-03T00:00:00.000Z'),
      });

      expect(result).toEqual([
        expect.objectContaining({
          failedMessages: [
            {
              errorSummary: '{"message": "model failed mid stream"}',
              messageId: 'agent-signal-review-context-reflection-message-error',
            },
          ],
          failedToolCalls: [
            {
              apiName: 'search',
              errorSummary: '{"message": "upstream timeout during reflection"}',
              identifier: 'web-search',
              messageId: 'agent-signal-review-context-reflection-tool-error',
              toolCallId: 'tool-call-reflection',
            },
          ],
          failedToolCount: 1,
          failureCount: 1,
          topicId,
        }),
      ]);
    });

    it('returns an empty list when the topic has no in-window activity', async () => {
      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values(createReviewAgents(agentId, userId));
      await serverDB.insert(topics).values({
        agentId,
        id: topicId,
        title: 'Self reflection topic',
        userId,
      });
      await serverDB.insert(messages).values({
        agentId,
        content: 'outside window message',
        createdAt: new Date('2026-05-10T12:00:00.000Z'),
        id: 'agent-signal-review-context-reflection-outside',
        role: 'assistant',
        topicId,
        userId,
      });

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      const result = await model.listSelfReflectionTopicActivity({
        agentId,
        topicId,
        windowEnd: new Date('2026-05-03T23:59:59.999Z'),
        windowStart: new Date('2026-05-03T00:00:00.000Z'),
      });

      expect(result).toEqual([]);
    });

    it('excludes agent-share visitor topics even when scoped by topicId', async () => {
      const visitorTopicId = 'agent-signal-review-context-reflection-visitor-topic';

      await serverDB.insert(users).values({ id: userId });
      await serverDB.insert(agents).values(createReviewAgents(agentId, userId));
      // Agent-share visitor topic: stored under the creator's userId (billing
      // attribution) but carries a visitor senderId, so it must be excluded.
      await serverDB.insert(topics).values({
        agentId,
        id: visitorTopicId,
        senderId: 'visitor-user-x',
        title: 'Visitor topic',
        userId,
      });
      await serverDB.insert(messages).values({
        agentId,
        content: 'visitor message',
        createdAt: new Date('2026-05-03T12:00:00.000Z'),
        id: 'agent-signal-review-context-reflection-visitor-message',
        role: 'assistant',
        topicId: visitorTopicId,
        userId,
      });

      const model = new AgentSignalReviewContextModel(serverDB, userId);

      const result = await model.listSelfReflectionTopicActivity({
        agentId,
        topicId: visitorTopicId,
        windowEnd: new Date('2026-05-03T23:59:59.999Z'),
        windowStart: new Date('2026-05-03T00:00:00.000Z'),
      });

      expect(result).toEqual([]);
    });
  });
});
