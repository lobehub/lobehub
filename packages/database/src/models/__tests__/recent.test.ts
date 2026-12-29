// @vitest-environment node
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agents,
  chatGroups,
  documents,
  knowledgeBases,
  messages,
  tasks,
  topics,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { RecentModel } from '../recent';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'recent-model-test-user';
const otherUserId = 'recent-model-test-other-user';

const recentModel = new RecentModel(serverDB, userId);

const now = () => new Date();
const minutesAgo = (n: number) => new Date(Date.now() - n * 60 * 1000);

const baseDocFields = {
  fileType: 'markdown',
  source: 'document',
  totalCharCount: 100,
  totalLineCount: 5,
} as const;

const baseTaskFields = {
  instruction: 'do the thing',
  seq: 1,
} as const;

describe('RecentModel', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  describe('queryRecent', () => {
    it('returns empty array when user has no recent items', async () => {
      const result = await recentModel.queryRecent();
      expect(result).toEqual([]);
    });

    it('only returns rows for the calling user', async () => {
      await serverDB.insert(agents).values({ id: 'agent-mine', userId, slug: 'inbox' });
      await serverDB
        .insert(agents)
        .values({ id: 'agent-other', userId: otherUserId, slug: 'inbox' });

      await serverDB.insert(topics).values([
        { id: 'topic-mine', userId, agentId: 'agent-mine', title: 'mine', updatedAt: now() },
        {
          id: 'topic-other',
          userId: otherUserId,
          agentId: 'agent-other',
          title: 'other',
          updatedAt: now(),
        },
      ]);

      const result = await recentModel.queryRecent();
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ id: 'topic-mine', type: 'topic', status: null });
    });

    describe('topics arm', () => {
      it('includes inbox-agent topics and group topics', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });
        await serverDB.insert(chatGroups).values({ id: 'group-1', userId });

        await serverDB.insert(topics).values([
          {
            id: 'topic-inbox',
            userId,
            agentId: 'agent-inbox',
            title: 'inbox topic',
            updatedAt: minutesAgo(5),
          },
          {
            id: 'topic-group',
            userId,
            groupId: 'group-1',
            title: 'group topic',
            updatedAt: minutesAgo(2),
          },
        ]);

        const result = await recentModel.queryRecent();
        expect(result.map((r) => r.id)).toEqual(['topic-group', 'topic-inbox']);
        expect(result[0]).toMatchObject({
          id: 'topic-group',
          type: 'topic',
          routeId: null,
          routeGroupId: 'group-1',
        });
        expect(result[1]).toMatchObject({
          id: 'topic-inbox',
          type: 'topic',
          routeId: 'agent-inbox',
          routeGroupId: null,
        });
      });

      it('orders topic rows by topic updatedAt even when messages are newer', async () => {
        await serverDB.insert(agents).values({ id: 'agent-activity', userId, virtual: false });
        await serverDB.insert(topics).values([
          {
            agentId: 'agent-activity',
            id: 'topic-old-row-latest-message',
            title: 'latest message is ignored',
            updatedAt: minutesAgo(30),
            userId,
          },
          {
            agentId: 'agent-activity',
            id: 'topic-new-row-old-message',
            title: 'newer topic row',
            updatedAt: minutesAgo(5),
            userId,
          },
        ]);
        await serverDB.insert(messages).values({
          id: 'recent-topic-latest-message',
          role: 'user',
          topicId: 'topic-old-row-latest-message',
          updatedAt: now(),
          userId,
        });

        const result = await recentModel.queryRecent();

        expect(result.map((row) => row.id)).toEqual([
          'topic-new-row-old-message',
          'topic-old-row-latest-message',
        ]);
        expect(result[0].updatedAt.getTime()).toBeGreaterThan(result[1].updatedAt.getTime());
      });

      it('includes topics on non-virtual non-group agents', async () => {
        await serverDB.insert(agents).values({ id: 'agent-real', userId, virtual: false });

        await serverDB.insert(topics).values({
          id: 'topic-real',
          userId,
          agentId: 'agent-real',
          title: 'real',
          updatedAt: now(),
        });

        const result = await recentModel.queryRecent();
        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('topic-real');
      });

      it('excludes agent-share visitor topics', async () => {
        // Agent-share visitor topics keep the creator's userId, but a non-null
        // senderId marks them as visitor traffic that must not surface in the
        // creator's own Recent feed.
        await serverDB.insert(agents).values({ id: 'agent-share-recent', userId, virtual: false });

        await serverDB.insert(topics).values([
          {
            id: 'topic-visitor-recent',
            userId,
            agentId: 'agent-share-recent',
            senderId: 'visitor-user-x',
            title: 'visitor topic',
            updatedAt: minutesAgo(1),
          },
          {
            id: 'topic-creator-recent',
            userId,
            agentId: 'agent-share-recent',
            title: 'creator topic',
            updatedAt: minutesAgo(5),
          },
        ]);

        const result = await recentModel.queryRecent();
        expect(result.map((r) => r.id)).toEqual(['topic-creator-recent']);
      });

      it('excludes topics on virtual agents that are not in a group', async () => {
        await serverDB.insert(agents).values({ id: 'agent-virtual', userId, virtual: true });

        await serverDB.insert(topics).values({
          id: 'topic-virtual',
          userId,
          agentId: 'agent-virtual',
          title: 'virtual',
          updatedAt: now(),
        });

        const result = await recentModel.queryRecent();
        expect(result).toEqual([]);
      });

      it('excludes topics with system triggers', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });

        await serverDB.insert(topics).values([
          { id: 'topic-cron', userId, agentId: 'agent-inbox', trigger: 'cron', updatedAt: now() },
          { id: 'topic-eval', userId, agentId: 'agent-inbox', trigger: 'eval', updatedAt: now() },
          {
            id: 'topic-task',
            userId,
            agentId: 'agent-inbox',
            trigger: 'task_manager',
            updatedAt: now(),
          },
          {
            id: 'topic-task2',
            userId,
            agentId: 'agent-inbox',
            trigger: 'task',
            updatedAt: now(),
          },
          {
            id: 'topic-channel',
            userId,
            agentId: 'agent-inbox',
            trigger: 'channel',
            updatedAt: now(),
          },
          {
            id: 'topic-chat',
            userId,
            agentId: 'agent-inbox',
            trigger: 'chat',
            updatedAt: now(),
          },
        ]);

        const result = await recentModel.queryRecent();
        expect(result.map((r) => r.id)).toEqual(['topic-chat']);
      });

      it('keeps archived topics unless excludeArchived is set', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });
        await serverDB.insert(topics).values([
          {
            agentId: 'agent-inbox',
            id: 'topic-active',
            status: 'active',
            updatedAt: minutesAgo(1),
            userId,
          },
          { agentId: 'agent-inbox', id: 'topic-null', updatedAt: minutesAgo(2), userId },
          {
            agentId: 'agent-inbox',
            id: 'topic-completed',
            status: 'completed',
            updatedAt: minutesAgo(3),
            userId,
          },
          {
            agentId: 'agent-inbox',
            id: 'topic-archived',
            status: 'archived',
            updatedAt: minutesAgo(4),
            userId,
          },
          {
            agentId: 'agent-inbox',
            id: 'topic-unread',
            status: 'unread',
            updatedAt: minutesAgo(5),
            userId,
          },
        ]);

        const all = await recentModel.queryRecent(10, ['topic']);
        expect(all.map((r) => r.id)).toEqual([
          'topic-active',
          'topic-null',
          'topic-completed',
          'topic-archived',
        ]);

        const unarchived = await recentModel.queryRecent(10, ['topic'], false, false, false, true);
        expect(unarchived.map((r) => r.id)).toEqual(['topic-active', 'topic-null']);
      });

      it('falls back to "Untitled Topic" when title is null', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });
        await serverDB.insert(topics).values({
          id: 'topic-untitled',
          userId,
          agentId: 'agent-inbox',
          title: null,
          updatedAt: now(),
        });

        const result = await recentModel.queryRecent();
        expect(result[0].title).toBe('Untitled Topic');
      });

      it('returns topic metadata when present', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });
        await serverDB.insert(topics).values({
          id: 'topic-with-meta',
          userId,
          agentId: 'agent-inbox',
          metadata: { bot: { platform: 'slack' } } as any,
          updatedAt: now(),
        });

        const result = await recentModel.queryRecent();
        expect(result[0].metadata).toEqual({ bot: { platform: 'slack' } });
      });
    });

    describe('documents arm', () => {
      it('includes user-authored "api" pages', async () => {
        await serverDB.insert(documents).values({
          id: 'doc-api',
          userId,
          title: 'My Page',
          sourceType: 'api',
          updatedAt: now(),
          ...baseDocFields,
        });

        const result = await recentModel.queryRecent();
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({
          id: 'doc-api',
          type: 'document',
          title: 'My Page',
          routeId: null,
          routeGroupId: null,
          metadata: undefined,
        });
      });

      it('excludes web-browsing scraped pages (sourceType "web")', async () => {
        await serverDB.insert(documents).values([
          {
            id: 'doc-api',
            userId,
            title: 'Real Page',
            sourceType: 'api',
            updatedAt: minutesAgo(1),
            ...baseDocFields,
          },
          {
            id: 'doc-web',
            userId,
            title: 'XAU USD | Gold Spot US Dollar',
            sourceType: 'web',
            updatedAt: now(),
            ...baseDocFields,
          },
        ]);

        const result = await recentModel.queryRecent();
        expect(result.map((r) => r.id)).toEqual(['doc-api']);
        expect(result[0].status).toBeNull();
      });

      it('excludes file uploads (sourceType "file")', async () => {
        await serverDB.insert(documents).values({
          id: 'doc-file',
          userId,
          sourceType: 'file',
          updatedAt: now(),
          ...baseDocFields,
        });

        const result = await recentModel.queryRecent();
        expect(result).toEqual([]);
      });

      it('excludes agent-owned document rows', async () => {
        await serverDB.insert(documents).values([
          {
            id: 'doc-agent',
            userId,
            sourceType: 'agent',
            updatedAt: minutesAgo(1),
            ...baseDocFields,
          },
          {
            id: 'doc-agent-signal',
            userId,
            sourceType: 'agent-signal',
            updatedAt: now(),
            ...baseDocFields,
          },
        ]);

        const result = await recentModel.queryRecent();
        expect(result).toEqual([]);
      });

      it('excludes documents inside a knowledge base', async () => {
        await serverDB.insert(knowledgeBases).values({ id: 'kb-1', userId, name: 'kb' });
        await serverDB.insert(documents).values({
          id: 'doc-kb',
          userId,
          title: 'kb doc',
          sourceType: 'api',
          knowledgeBaseId: 'kb-1',
          updatedAt: now(),
          ...baseDocFields,
        });

        const result = await recentModel.queryRecent();
        expect(result).toEqual([]);
      });

      it('excludes folder documents', async () => {
        await serverDB.insert(documents).values({
          id: 'doc-folder',
          userId,
          title: 'Folder',
          sourceType: 'api',
          updatedAt: now(),
          ...baseDocFields,
          fileType: 'custom/folder',
        });

        const result = await recentModel.queryRecent();
        expect(result).toEqual([]);
      });

      it('falls back to filename then "Untitled Document" when title is null', async () => {
        await serverDB.insert(documents).values([
          {
            id: 'doc-fallback-filename',
            userId,
            title: null,
            filename: 'notes.md',
            sourceType: 'api',
            updatedAt: minutesAgo(1),
            ...baseDocFields,
          },
          {
            id: 'doc-untitled',
            userId,
            title: null,
            filename: null,
            sourceType: 'api',
            updatedAt: now(),
            ...baseDocFields,
          },
        ]);

        const result = await recentModel.queryRecent();
        const byId = Object.fromEntries(result.map((r) => [r.id, r.title]));
        expect(byId['doc-fallback-filename']).toBe('notes.md');
        expect(byId['doc-untitled']).toBe('Untitled Document');
      });
    });

    describe('tasks arm', () => {
      it('includes active tasks and surfaces assigneeAgentId as routeId', async () => {
        await serverDB.insert(agents).values({ id: 'agent-assignee', userId });

        await serverDB.insert(tasks).values({
          id: 'task-active',
          createdByUserId: userId,
          assigneeAgentId: 'agent-assignee',
          identifier: 'T-1',
          name: 'Active Task',
          status: 'running',
          updatedAt: now(),
          ...baseTaskFields,
        });

        const result = await recentModel.queryRecent();
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({
          id: 'task-active',
          taskIdentifier: 'T-1',
          type: 'task',
          title: 'Active Task',
          routeId: 'agent-assignee',
          routeGroupId: null,
          status: 'running',
        });
      });

      it('surfaces task status so home can render the icon without a second task.detail call', async () => {
        await serverDB.insert(tasks).values([
          {
            id: 'task-paused',
            createdByUserId: userId,
            identifier: 'T-P',
            status: 'paused',
            updatedAt: minutesAgo(2),
            ...baseTaskFields,
          },
          {
            id: 'task-pending',
            createdByUserId: userId,
            identifier: 'T-Q',
            status: 'pending',
            updatedAt: minutesAgo(1),
            ...baseTaskFields,
          },
        ]);

        const result = await recentModel.queryRecent();
        const byId = Object.fromEntries(result.map((r) => [r.id, r.status]));
        expect(byId['task-paused']).toBe('paused');
        expect(byId['task-pending']).toBe('pending');
      });

      it('excludes completed and canceled tasks', async () => {
        await serverDB.insert(tasks).values([
          {
            id: 'task-done',
            createdByUserId: userId,
            identifier: 'T-2',
            status: 'completed',
            updatedAt: now(),
            ...baseTaskFields,
          },
          {
            id: 'task-canceled',
            createdByUserId: userId,
            identifier: 'T-3',
            status: 'canceled',
            updatedAt: now(),
            ...baseTaskFields,
          },
          {
            id: 'task-running',
            createdByUserId: userId,
            identifier: 'T-4',
            status: 'running',
            updatedAt: now(),
            ...baseTaskFields,
          },
        ]);

        const result = await recentModel.queryRecent();
        expect(result.map((r) => r.id)).toEqual(['task-running']);
      });

      it('falls back from name → instruction → "Untitled Task"', async () => {
        await serverDB.insert(tasks).values([
          {
            id: 'task-named',
            createdByUserId: userId,
            identifier: 'T-A',
            name: 'Named',
            instruction: 'do A',
            seq: 1,
            status: 'running',
            updatedAt: minutesAgo(2),
          },
          {
            id: 'task-instruction',
            createdByUserId: userId,
            identifier: 'T-B',
            name: null,
            instruction: 'fallback to instruction',
            seq: 2,
            status: 'running',
            updatedAt: minutesAgo(1),
          },
        ]);

        const result = await recentModel.queryRecent();
        const byId = Object.fromEntries(result.map((r) => [r.id, r.title]));
        expect(byId['task-named']).toBe('Named');
        expect(byId['task-instruction']).toBe('fallback to instruction');

        // `slugTitle` deliberately does NOT take that fallback: it feeds the
        // task link, and a prompt body in the path would reach browser history,
        // analytics page views and every copied link.
        const slugById = Object.fromEntries(result.map((r) => [r.id, r.slugTitle]));
        expect(slugById['task-named']).toBe('Named');
        expect(slugById['task-instruction']).toBeNull();
      });
    });

    describe('combined results', () => {
      it('limits sidebar recents after filtering to interactive chats', async () => {
        const agentId = 'sidebar-agent';
        await serverDB.insert(agents).values({ id: agentId, slug: 'inbox', userId });
        await serverDB.insert(chatGroups).values({ id: 'sidebar-group', userId });
        const topic = { agentId, userId, updatedAt: now() };
        await serverDB.insert(topics).values([
          { ...topic, id: 'signal', trigger: 'agent_signal' },
          { ...topic, id: 'api-call', trigger: 'api' },
          { ...topic, id: 'from-cli', trigger: 'cli', updatedAt: minutesAgo(5) },
          { ...topic, id: 'scheduled', trigger: 'cron' },
          // Verification topics store a taskId outside the chat metadata contract.
          { ...topic, id: 'verification', metadata: sql`jsonb_build_object('taskId', 'task')` },
          { ...topic, id: 'temporary', mode: 'temp', trigger: 'chat' },
          { ...topic, id: 'archived', status: 'completed', trigger: 'chat' },
          { ...topic, id: 'legacy', updatedAt: minutesAgo(4) },
          { ...topic, id: 'chat', trigger: 'chat', status: 'running', updatedAt: minutesAgo(3) },
          { groupId: 'sidebar-group', id: 'group-chat', updatedAt: minutesAgo(1), userId },
        ]);
        const page = {
          ...baseDocFields,
          fileType: 'custom/document',
          sourceType: 'api' as const,
          updatedAt: now(),
          userId,
        };
        await serverDB.insert(documents).values([
          { ...page, fileType: 'agent/plan', id: 'plan' },
          { ...page, fileType: 'report', id: 'report' },
          { ...page, createdByAgentId: agentId, id: 'generated' },
          { ...page, id: 'page', updatedAt: minutesAgo(2) },
        ]);
        await serverDB
          .insert(tasks)
          .values({ ...baseTaskFields, createdByUserId: userId, id: 'task', identifier: 'TASK-1' });

        // Recent lists conversations only: pages and tasks never reach it.
        const sidebar = await recentModel.queryRecent(2, 'sidebar');
        expect(sidebar.map((row) => row.id)).toEqual(['group-chat', 'chat']);
        expect(sidebar[0].routeGroupId).toBe('sidebar-group');
        const drawer = await recentModel.queryRecent(50, 'sidebar');
        expect(drawer.map((row) => row.id)).toEqual(['group-chat', 'chat', 'legacy', 'from-cli']);
      });

      it('tells which sidebar conversations are running, unread or pinned', async () => {
        const agentId = 'state-agent';
        const runStartedAt = minutesAgo(7);
        await serverDB.insert(agents).values({ id: agentId, slug: 'inbox', userId });
        const topic = { agentId, trigger: 'chat', userId };
        await serverDB.insert(topics).values([
          {
            ...topic,
            id: 'running',
            metadata: { runStartedAt: runStartedAt.toISOString() } as any,
            status: 'running',
            updatedAt: minutesAgo(1),
          },
          { ...topic, id: 'unread', status: 'unread', updatedAt: minutesAgo(2) },
          { ...topic, favorite: true, id: 'idle', updatedAt: minutesAgo(3) },
        ]);

        const sidebar = await recentModel.queryRecent(10, 'sidebar');
        expect(sidebar.map((row) => [row.id, row.topicStatus, row.runStartedAt])).toEqual([
          ['running', 'running', runStartedAt],
          ['unread', 'unread', null],
          ['idle', 'active', null],
        ]);

        expect(sidebar.map((row) => !!row.favorite)).toEqual([false, false, true]);

        const [home] = await recentModel.queryRecent(10, ['topic']);
        expect(home).not.toHaveProperty('topicStatus');
      });

      it('orders all three types by updatedAt desc and applies the limit', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });

        await serverDB.insert(topics).values({
          id: 'topic-1',
          userId,
          agentId: 'agent-inbox',
          title: 'topic',
          updatedAt: minutesAgo(10),
        });
        await serverDB.insert(documents).values({
          id: 'doc-1',
          userId,
          title: 'doc',
          sourceType: 'api',
          updatedAt: minutesAgo(5),
          ...baseDocFields,
        });
        await serverDB.insert(tasks).values({
          id: 'task-1',
          createdByUserId: userId,
          identifier: 'T-1',
          name: 'task',
          status: 'running',
          updatedAt: minutesAgo(1),
          ...baseTaskFields,
        });

        const result = await recentModel.queryRecent(10);
        expect(result.map((r) => `${r.type}:${r.id}`)).toEqual([
          'task:task-1',
          'document:doc-1',
          'topic:topic-1',
        ]);

        const topicsOnly = await recentModel.queryRecent(10, ['topic']);
        expect(topicsOnly.map((r) => `${r.type}:${r.id}`)).toEqual(['topic:topic-1']);
      });

      it('respects the limit parameter', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });
        await serverDB.insert(topics).values(
          Array.from({ length: 5 }, (_, i) => ({
            id: `topic-${i}`,
            userId,
            agentId: 'agent-inbox',
            title: `t${i}`,
            updatedAt: minutesAgo(i),
          })),
        );

        const result = await recentModel.queryRecent(2);
        expect(result).toHaveLength(2);
        expect(result.map((r) => r.id)).toEqual(['topic-0', 'topic-1']);
      });

      it('applies the limit after excluding inbox topics and returns rich topic previews', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });
        await serverDB.insert(topics).values([
          {
            agentId: 'agent-inbox',
            id: 'topic-running',
            status: 'running',
            updatedAt: minutesAgo(1),
            userId,
          },
          {
            agentId: 'agent-inbox',
            id: 'topic-unread',
            status: 'unread',
            updatedAt: minutesAgo(2),
            userId,
          },
          {
            agentId: 'agent-inbox',
            description: 'Topic description',
            id: 'topic-recent-description',
            status: 'active',
            updatedAt: minutesAgo(3),
            userId,
          },
          {
            agentId: 'agent-inbox',
            id: 'topic-recent-answer',
            status: 'active',
            updatedAt: minutesAgo(4),
            userId,
          },
        ]);
        await serverDB.insert(messages).values({
          agentId: 'agent-inbox',
          content: 'Last assistant answer',
          id: 'recent-preview-message',
          role: 'assistant',
          topicId: 'topic-recent-answer',
          userId,
        });

        const result = await recentModel.queryRecent(2, ['topic'], true);

        expect(result.map((row) => row.id)).toEqual([
          'topic-recent-description',
          'topic-recent-answer',
        ]);
        expect(result[0].description).toBe('Topic description');
        expect(result[1].lastAssistantMessage).toBe('Last assistant answer');
      });

      it('strips markdown syntax from topic previews', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });
        await serverDB.insert(topics).values({
          agentId: 'agent-inbox',
          id: 'topic-markdown-preview',
          status: 'active',
          updatedAt: minutesAgo(1),
          userId,
        });
        await serverDB.insert(messages).values({
          agentId: 'agent-inbox',
          content:
            '## Heading\n\nSome **bold** text with a [link](https://example.com) and `code`.',
          id: 'markdown-preview-message',
          role: 'assistant',
          topicId: 'topic-markdown-preview',
          userId,
        });

        const result = await recentModel.queryRecent(1, ['topic'], true);

        expect(result[0].lastAssistantMessage).toBe(
          'Heading\n\nSome bold text with a link and code.',
        );
      });

      it('returns Date objects for updatedAt', async () => {
        await serverDB.insert(agents).values({ id: 'agent-inbox', userId, slug: 'inbox' });
        await serverDB.insert(topics).values({
          id: 'topic-date',
          userId,
          agentId: 'agent-inbox',
          updatedAt: now(),
        });

        const [row] = await recentModel.queryRecent();
        expect(row.updatedAt).toBeInstanceOf(Date);
      });
    });

    describe('workspace mode', () => {
      const workspaceId = 'recent-model-test-workspace';
      const workspaceModel = new RecentModel(serverDB, userId, workspaceId);

      beforeEach(async () => {
        await serverDB
          .insert(workspaces)
          .values({ id: workspaceId, name: 'ws', primaryOwnerId: userId, slug: workspaceId });
        await serverDB
          .insert(agents)
          .values({ id: 'agent-ws', userId, slug: 'inbox', workspaceId });
        await serverDB.insert(topics).values([
          {
            agentId: 'agent-ws',
            id: 'topic-ws-mine',
            title: 'mine',
            updatedAt: minutesAgo(1),
            userId,
            workspaceId,
          },
          {
            agentId: 'agent-ws',
            id: 'topic-ws-other',
            title: 'other',
            updatedAt: minutesAgo(2),
            userId: otherUserId,
            workspaceId,
          },
        ]);
      });

      it('returns every member topic with its author userId', async () => {
        const result = await workspaceModel.queryRecent();

        expect(result.map((r) => r.id)).toEqual(['topic-ws-mine', 'topic-ws-other']);
        expect(result.map((r) => r.userId)).toEqual([userId, otherUserId]);
      });

      it('narrows to the viewer own topics when mineOnly is set', async () => {
        const result = await workspaceModel.queryRecent(10, ['topic'], false, true);

        expect(result.map((r) => r.id)).toEqual(['topic-ws-mine']);
        expect(result[0].userId).toBe(userId);
      });

      describe('sharedOnly (team tab)', () => {
        // The parent lives in the SAME workspace — only its visibility marks it
        // as a personal conversation. `buildWorkspaceWhere` keeps a member's own
        // private rows visible, so the owner's own private agent is the one case
        // the workspace predicate cannot catch on its own.
        beforeEach(async () => {
          await serverDB.insert(agents).values([
            { id: 'agent-ws-private-mine', userId, visibility: 'private', workspaceId },
            {
              id: 'agent-ws-private-other',
              userId: otherUserId,
              visibility: 'private',
              workspaceId,
            },
          ]);
          await serverDB
            .insert(chatGroups)
            .values([{ id: 'group-ws-private-mine', userId, visibility: 'private', workspaceId }]);
          await serverDB.insert(topics).values([
            {
              agentId: 'agent-ws-private-mine',
              description: 'Private agent conversation summary',
              id: 'topic-private-agent-mine',
              title: 'Private agent conversation',
              updatedAt: minutesAgo(3),
              userId,
              workspaceId,
            },
            {
              agentId: 'agent-ws-private-other',
              id: 'topic-private-agent-other',
              title: 'Teammate private agent conversation',
              updatedAt: minutesAgo(4),
              userId: otherUserId,
              workspaceId,
            },
            {
              groupId: 'group-ws-private-mine',
              id: 'topic-private-group-mine',
              title: 'Private group conversation',
              updatedAt: minutesAgo(5),
              userId,
              workspaceId,
            },
          ]);
        });

        it('keeps the viewer own private-agent topics without sharedOnly', async () => {
          const result = await workspaceModel.queryRecent(10, ['topic']);

          expect(result.map((r) => r.id)).toContain('topic-private-agent-mine');
          expect(result.map((r) => r.id)).toContain('topic-private-group-mine');
        });

        it('drops topics owned by a private agent or group, including the viewer own', async () => {
          const result = await workspaceModel.queryRecent(10, ['topic'], true, false, true);

          expect(result.map((r) => r.id)).toEqual(['topic-ws-mine', 'topic-ws-other']);
          expect(result.map((r) => r.title)).not.toContain('Private agent conversation');
          expect(result.map((r) => r.description)).not.toContain(
            'Private agent conversation summary',
          );
        });

        it('never exposes a teammate private-agent topic in either mode', async () => {
          const teamFeed = await workspaceModel.queryRecent(10, ['topic'], false, false, true);
          const sidebarFeed = await workspaceModel.queryRecent(10, ['topic']);

          expect(teamFeed.map((r) => r.id)).not.toContain('topic-private-agent-other');
          expect(sidebarFeed.map((r) => r.id)).not.toContain('topic-private-agent-other');
        });
      });

      it.each(['agent', 'group'] as const)(
        'never exposes personal or foreign-workspace %s conversations in the team feed',
        async (kind) => {
          const foreignWorkspaceId = 'recent-foreign-workspace';
          await serverDB.insert(workspaces).values({
            id: foreignWorkspaceId,
            name: 'Other workspace',
            primaryOwnerId: otherUserId,
            slug: foreignWorkspaceId,
          });
          const resources = [
            { id: 'personal-resource', userId: otherUserId, workspaceId: null },
            {
              id: 'foreign-resource',
              userId: otherUserId,
              workspaceId: foreignWorkspaceId,
            },
          ];
          // Personal scope must be enforced even if visibility is public (the
          // default on legacy/personal rows). It is independent of private.
          if (kind === 'agent') await serverDB.insert(agents).values(resources);
          else await serverDB.insert(chatGroups).values(resources);

          const conversations = resources.flatMap((resource) =>
            [resource.workspaceId, workspaceId].map((topicWorkspaceId, index) => ({
              agentId: kind === 'agent' ? resource.id : null,
              description: 'Confidential conversation summary',
              groupId: kind === 'group' ? resource.id : null,
              id: `${resource.id}-topic-${index}`,
              title: 'Confidential conversation title',
              updatedAt: minutesAgo(-10),
              userId: otherUserId,
              // Cover both correctly scoped personal topics and legacy rows
              // stamped with the team workspace despite a personal parent.
              workspaceId: topicWorkspaceId,
            })),
          );
          await serverDB.insert(topics).values(conversations);
          await serverDB.insert(messages).values(
            conversations.map((topic) => ({
              content: 'Confidential assistant reply',
              role: 'assistant' as const,
              topicId: topic.id,
              userId: otherUserId,
              workspaceId: topic.workspaceId,
            })),
          );

          for (const viewerId of [userId, otherUserId]) {
            const viewer = new RecentModel(serverDB, viewerId, workspaceId);
            const result = await viewer.queryRecent(2, ['topic'], true, false);
            expect(result.map((row) => row.id)).toEqual(['topic-ws-mine', 'topic-ws-other']);
            expect(result.every((row) => row.description === null)).toBe(true);
            expect(result.every((row) => row.lastAssistantMessage === null)).toBe(true);
          }

          const personalModel = new RecentModel(serverDB, otherUserId);
          const personal = await personalModel.queryRecent(2, ['topic'], true);
          expect(personal.map((row) => row.id)).toEqual(['personal-resource-topic-0']);
          expect(personal[0].lastAssistantMessage).toBe('Confidential assistant reply');
        },
      );

      it.each(['agent', 'group'] as const)(
        'filters private %s topics by resource owner before pagination and preview loading',
        async (kind) => {
          const resources = [
            { id: 'recent-private-mine', userId, visibility: 'private' as const, workspaceId },
            {
              id: 'recent-private-other',
              userId: otherUserId,
              visibility: 'private' as const,
              workspaceId,
            },
            {
              id: 'recent-public-other',
              userId: otherUserId,
              visibility: 'public' as const,
              workspaceId,
            },
          ];
          if (kind === 'agent') await serverDB.insert(agents).values(resources);
          else await serverDB.insert(chatGroups).values(resources);

          await serverDB.insert(topics).values(
            resources.map((resource, index) => ({
              agentId: kind === 'agent' ? resource.id : null,
              groupId: kind === 'group' ? resource.id : null,
              id: `topic-${resource.id}`,
              title: resource.id,
              updatedAt: minutesAgo(-10 + index),
              // Access follows the resource owner, not the topic author.
              userId,
              workspaceId,
            })),
          );
          await serverDB.insert(messages).values({
            content: 'Private reply',
            role: 'assistant',
            topicId: 'topic-recent-private-other',
            userId: otherUserId,
            workspaceId,
          });

          for (const mineOnly of [false, true]) {
            const result = await workspaceModel.queryRecent(2, ['topic'], true, mineOnly);
            expect(result.map((row) => row.id)).toEqual([
              'topic-recent-private-mine',
              'topic-recent-public-other',
            ]);
            expect(result.every((row) => row.lastAssistantMessage === null)).toBe(true);
          }

          const otherModel = new RecentModel(serverDB, otherUserId, workspaceId);
          const result = await otherModel.queryRecent(2, ['topic'], true);
          expect(result.map((row) => row.id)).toEqual([
            'topic-recent-private-other',
            'topic-recent-public-other',
          ]);
          expect(result[0].lastAssistantMessage).toBe('Private reply');
        },
      );
    });
  });
});
