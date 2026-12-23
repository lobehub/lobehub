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
    });
  });
};
