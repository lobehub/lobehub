import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import type { FtsSearchRepo } from '../index';

const userId = 'fts-automated-prompt-user';

export const describeFtsSearchAutomatedPromptBehavior = ({
  createRepo,
  db,
}: {
  createRepo: (db: LobeChatDatabase, userId: string) => FtsSearchRepo;
  db: LobeChatDatabase;
}) => {
  describe('automated prompt and hidden system topic filtering', () => {
    beforeEach(async () => {
      await db.delete(users);
      await db.insert(users).values({ id: userId });
    });

    afterEach(async () => {
      await db.delete(users);
    });

    it('excludes hidden system topics and automated user prompts while keeping real work', async () => {
      await db.insert(topics).values([
        { id: 'auto-pg-chat', title: 'Zephyr chat topic', trigger: 'chat', userId },
        { id: 'auto-pg-doc', title: 'Zephyr doc topic', trigger: 'document', userId },
        { id: 'auto-pg-task', title: 'Zephyr task topic', trigger: 'task', userId },
        { id: 'auto-pg-verify', title: 'Zephyr verify topic', trigger: 'verify', userId },
        {
          id: 'auto-pg-verify-legacy',
          metadata: sql`jsonb_build_object('taskId', 'task_pg_legacy')`,
          title: 'Zephyr legacy verify topic',
          userId,
        },
        { id: 'auto-pg-signal', title: 'Zephyr signal topic', trigger: 'agent_signal', userId },
        {
          id: 'auto-pg-onboarding',
          title: 'Zephyr onboarding topic',
          trigger: 'onboarding',
          userId,
        },
      ]);

      await db.insert(messages).values([
        {
          content: 'Zephyr chat message',
          id: 'pg-m-chat',
          role: 'user',
          topicId: 'auto-pg-chat',
          userId,
        },
        {
          content: 'Zephyr doc message',
          id: 'pg-m-doc',
          role: 'user',
          topicId: 'auto-pg-doc',
          userId,
        },
        {
          content: 'Zephyr task prompt',
          id: 'pg-m-task-user',
          role: 'user',
          topicId: 'auto-pg-task',
          userId,
        },
        {
          content: 'Zephyr task reply',
          id: 'pg-m-task-assistant',
          role: 'assistant',
          topicId: 'auto-pg-task',
          userId,
        },
        {
          content: 'Zephyr verify prompt',
          id: 'pg-m-verify-user',
          role: 'user',
          topicId: 'auto-pg-verify',
          userId,
        },
        {
          content: 'Zephyr legacy verify prompt',
          id: 'pg-m-verify-legacy-user',
          role: 'user',
          topicId: 'auto-pg-verify-legacy',
          userId,
        },
        {
          content: 'Zephyr signal prompt',
          id: 'pg-m-signal-user',
          role: 'user',
          topicId: 'auto-pg-signal',
          userId,
        },
        {
          content: 'Zephyr signal reply',
          id: 'pg-m-signal-assistant',
          role: 'assistant',
          topicId: 'auto-pg-signal',
          userId,
        },
        {
          content: 'Zephyr onboarding prompt',
          id: 'pg-m-onboarding-user',
          role: 'user',
          topicId: 'auto-pg-onboarding',
          userId,
        },
        {
          content: 'Zephyr onboarding reply',
          id: 'pg-m-onboarding-assistant',
          role: 'assistant',
          topicId: 'auto-pg-onboarding',
          userId,
        },
      ]);

      const repo = createRepo(db, userId);

      const topicResults = await repo.search({
        limitPerType: 20,
        query: 'Zephyr',
        type: 'topic',
      });
      const topicIds = topicResults.map((r) => r.id);
      expect(topicIds).toContain('auto-pg-chat');
      expect(topicIds).toContain('auto-pg-task');
      expect(topicIds).not.toContain('auto-pg-signal');
      expect(topicIds).not.toContain('auto-pg-onboarding');

      const messageResults = await repo.search({
        limitPerType: 20,
        query: 'Zephyr',
        type: 'message',
      });
      expect(messageResults.map((r) => r.id).sort()).toEqual([
        'pg-m-chat',
        'pg-m-doc',
        'pg-m-task-assistant',
      ]);
      expect(
        (messageResults as Array<{ id: string; topicTitle?: string | null }>).find(
          (r) => r.id === 'pg-m-chat',
        )?.topicTitle,
      ).toBe('Zephyr chat topic');
    });

    it('filters hidden system topics and automated user prompts before candidate cutoff', async () => {
      const olderTime = new Date('2026-01-01T00:00:00Z');
      const noiseCount = 25;

      const noiseTopics = Array.from({ length: noiseCount }, (_, index) => ({
        createdAt: new Date(Date.UTC(2026, 5, 1, 0, 0, index)),
        id: `auto-cutoff-signal-topic-${index}`,
        title: `Quasar noise topic ${index}`,
        trigger: 'agent_signal',
        updatedAt: new Date(Date.UTC(2026, 5, 1, 0, 0, index)),
        userId,
      }));

      await db.insert(topics).values([
        {
          createdAt: olderTime,
          id: 'auto-cutoff-real-topic',
          title: 'Quasar real topic',
          trigger: 'chat',
          updatedAt: olderTime,
          userId,
        },
        {
          createdAt: olderTime,
          id: 'auto-cutoff-task-topic',
          title: 'Quasar task topic',
          trigger: 'task',
          updatedAt: olderTime,
          userId,
        },
        {
          createdAt: olderTime,
          id: 'auto-cutoff-verify-topic',
          title: 'Quasar verify topic',
          trigger: 'verify',
          updatedAt: olderTime,
          userId,
        },
        ...noiseTopics,
      ]);

      const noiseTriggers = ['task', 'verify', 'agent_signal'] as const;
      const noiseTopicIds = [
        'auto-cutoff-task-topic',
        'auto-cutoff-verify-topic',
        'auto-cutoff-signal-topic-0',
      ];
      const noiseMessages = Array.from({ length: noiseCount }, (_, index) => ({
        content: `Quasar automated prompt ${index}`,
        createdAt: new Date(Date.UTC(2026, 5, 1, 0, 0, index)),
        id: `auto-cutoff-noise-msg-${index}`,
        role: 'user' as const,
        topicId: noiseTopicIds[index % noiseTriggers.length],
        updatedAt: new Date(Date.UTC(2026, 5, 1, 0, 0, index)),
        userId,
      }));

      await db.insert(messages).values([
        {
          content: 'Quasar real user message',
          createdAt: olderTime,
          id: 'auto-cutoff-real-msg',
          role: 'user',
          topicId: 'auto-cutoff-real-topic',
          updatedAt: olderTime,
          userId,
        },
        ...noiseMessages,
      ]);

      const repo = createRepo(db, userId);

      // Default limitPerType is 5 (candidateLimit = 20); 25 newer noise rows must not hide real hits.
      const topicResults = await repo.search({
        limitPerType: 5,
        query: 'Quasar',
        type: 'topic',
      });
      expect(topicResults.map((r) => r.id)).toContain('auto-cutoff-real-topic');
      expect(topicResults.every((r) => !r.id.startsWith('auto-cutoff-signal-topic-'))).toBe(true);

      const messageResults = await repo.search({
        limitPerType: 5,
        query: 'Quasar',
        type: 'message',
      });
      expect(messageResults.map((r) => r.id)).toEqual(['auto-cutoff-real-msg']);
    });
  });
};
