// @vitest-environment node
import { TRASH_RETENTION_MS } from '@lobechat/const';
import { getTestDB } from '@lobechat/database/test-utils';
import { FileSource } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';
import { FileModel } from '@/database/models/file';
import { TopicModel } from '@/database/models/topic';
import {
  agentDocuments,
  agentShares,
  documents,
  files,
  globalFiles,
  messagePlugins,
  messages,
  trashItems,
  users,
  works,
  workVersions,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { TrashService } from '../index';
import { withClockPastBudgetAfterFirstRead } from './clock';

vi.mock('@/server/services/worktreeCleanup', () => ({ scheduleWorktreeCleanup: vi.fn() }));

/** Storage keys the purge asked object storage to remove. */
const deletedKeys = vi.hoisted(() => [] as string[]);

// Object storage is the only fake: the reference-safe file cleanup runs on the real model.
// `FileModel` is read when a service is constructed, long after the hoisted factory ran.
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function (db: LobeChatDatabase, userId: string, workspaceId?: string) {
    return {
      deleteFile: async (key: string) => {
        deletedKeys.push(key);
      },
      deleteFiles: async (keys: string[]) => {
        deletedKeys.push(...keys);
      },
      removeUnreferencedFile: async (id: string, source: FileSource) => {
        const file = await new FileModel(db, userId, workspaceId).deleteUnreferenced(id, {
          source,
        });
        if (file) deletedKeys.push(file.url);
      },
    };
  }),
}));

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'storage-release-user';

let service: TrashService;
let agentModel: AgentModel;
let topicModel: TopicModel;
let fileModel: FileModel;

beforeEach(async () => {
  deletedKeys.length = 0;
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
  await serverDB.insert(users).values({ id: userId });
  service = new TrashService(serverDB, userId);
  agentModel = new AgentModel(serverDB, userId);
  topicModel = new TopicModel(serverDB, userId);
  fileModel = new FileModel(serverDB, userId);
});

afterEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

/** A stored object: its global row plus the user's file row pointing at it. */
const addFile = async (
  id: string,
  params: { metadata?: Record<string, unknown>; size?: number; source?: FileSource } = {},
) => {
  const hash = `hash-${id}`;
  const url = `files/${id}.png`;
  await serverDB.insert(globalFiles).values({
    creator: userId,
    fileType: 'image/png',
    hashId: hash,
    size: params.size ?? 100,
    url,
  });
  await serverDB.insert(files).values({
    fileHash: hash,
    fileType: 'image/png',
    id,
    metadata: params.metadata,
    name: `${id}.png`,
    size: params.size ?? 100,
    source: params.source,
    url,
    userId,
  });
  return url;
};

/** An agent document whose original upload is `fileId`, as `AgentDocumentsService.importFile` writes it. */
const addAgentDocument = async (agentId: string, fileId: string) => {
  await addFile(fileId, { source: FileSource.AgentDocument });
  const [document] = await serverDB
    .insert(documents)
    .values({
      fileId,
      fileType: 'image/png',
      filename: `${fileId}.png`,
      source: `agent-document://${agentId}/${fileId}.png`,
      sourceType: 'file',
      totalCharCount: 0,
      totalLineCount: 0,
      userId,
    })
    .returning();
  const [binding] = await serverDB
    .insert(agentDocuments)
    .values({ agentId, documentId: document.id, userId })
    .returning();
  return { bindingId: binding.id, documentId: document.id };
};

/** A tool message whose result echoed an uploaded image (CC `Read` on an image file). */
const addToolResultImage = async (params: { fileId: string; topicId: string; agentId: string }) => {
  const messageId = `msg-${params.fileId}-${Math.random().toString(36).slice(2, 8)}`;
  await serverDB.insert(messages).values({
    agentId: params.agentId,
    content: 'read image',
    id: messageId,
    role: 'tool',
    topicId: params.topicId,
    userId,
  });
  await serverDB.insert(messagePlugins).values({
    apiName: 'Read',
    id: messageId,
    identifier: 'claude-code',
    state: { images: [{ fileId: params.fileId, mediaType: 'image/png', url: 'u' }] },
    toolCallId: `call-${messageId}`,
    userId,
  });
  return messageId;
};

const fileIds = async (ids: string[]) =>
  (await serverDB.select({ id: files.id }).from(files).where(inArray(files.id, ids))).map(
    (row) => row.id,
  );

describe('storage release on permanent delete', () => {
  describe('agent purge', () => {
    it("deletes the agent's documents and their hidden uploads, releasing their storage", async () => {
      const agent = await agentModel.create({ title: 'Writer' });
      const { documentId } = await addAgentDocument(agent.id, 'file-agent-doc');
      await addFile('file-library');
      expect(await fileModel.countUsage()).toBe(200);

      const root = await service.trashAgent(agent.id);
      await service.purge([root!.id]);

      expect(await serverDB.select().from(documents).where(eq(documents.id, documentId))).toEqual(
        [],
      );
      expect(await fileIds(['file-agent-doc', 'file-library'])).toEqual(['file-library']);
      expect(await fileModel.countUsage()).toBe(100);
      expect(deletedKeys).toEqual(['files/file-agent-doc.png']);
    });

    it('keeps a document another agent still binds', async () => {
      const agent = await agentModel.create({ title: 'Writer' });
      const other = await agentModel.create({ title: 'Reviewer' });
      const { documentId } = await addAgentDocument(agent.id, 'file-shared-doc');
      await serverDB.insert(agentDocuments).values({ agentId: other.id, documentId, userId });

      const root = await service.trashAgent(agent.id);
      await service.purge([root!.id]);

      expect(await fileIds(['file-shared-doc'])).toEqual(['file-shared-doc']);
      expect(deletedKeys).toEqual([]);
    });

    it("removes the files visitors uploaded through the agent's public share", async () => {
      const agent = await agentModel.create({ title: 'Public' });
      const other = await agentModel.create({ title: 'Other' });
      const [share] = await serverDB
        .insert(agentShares)
        .values({ agentId: agent.id, visibility: 'link' })
        .returning();
      const [otherShare] = await serverDB
        .insert(agentShares)
        .values({ agentId: other.id, visibility: 'link' })
        .returning();
      await addFile('file-visitor', {
        metadata: { agentShare: { shareId: share.id, visitorUserId: 'visitor' } },
      });
      await addFile('file-other-visitor', {
        metadata: { agentShare: { shareId: otherShare.id, visitorUserId: 'visitor' } },
      });
      expect(await fileModel.countUsage()).toBe(200);

      const root = await service.trashAgent(agent.id);
      await service.purge([root!.id]);

      expect(await fileIds(['file-visitor', 'file-other-visitor'])).toEqual(['file-other-visitor']);
      expect(await fileModel.countUsage()).toBe(100);
      expect(deletedKeys).toEqual(['files/file-visitor.png']);
    });

    it("removes the tool-result images of the agent's conversations", async () => {
      const agent = await agentModel.create({ title: 'Coder' });
      const topic = await topicModel.create({ agentId: agent.id, title: 't' });
      await addFile('file-tool-image', { source: FileSource.ToolResult });
      await addToolResultImage({ agentId: agent.id, fileId: 'file-tool-image', topicId: topic.id });

      const root = await service.trashAgent(agent.id);
      await service.purge([root!.id]);

      expect(await fileIds(['file-tool-image'])).toEqual([]);
      expect(deletedKeys).toEqual(['files/file-tool-image.png']);
    });
  });

  describe('tool-result images', () => {
    it('removes the images of a purged topic', async () => {
      const agent = await agentModel.create({ title: 'Coder' });
      const topic = await topicModel.create({ agentId: agent.id, title: 't' });
      await addFile('file-topic-image', { source: FileSource.ToolResult });
      await addToolResultImage({
        agentId: agent.id,
        fileId: 'file-topic-image',
        topicId: topic.id,
      });
      expect(await fileModel.countUsage()).toBe(100);

      const [root] = await service.trashTopics([topic.id]);
      await service.purge([root.id]);

      expect(await fileIds(['file-topic-image'])).toEqual([]);
      expect(await fileModel.countUsage()).toBe(0);
      expect(deletedKeys).toEqual(['files/file-topic-image.png']);
    });

    it('removes the images of a purged message', async () => {
      const agent = await agentModel.create({ title: 'Coder' });
      const topic = await topicModel.create({ agentId: agent.id, title: 't' });
      await addFile('file-message-image', { source: FileSource.ToolResult });
      const messageId = await addToolResultImage({
        agentId: agent.id,
        fileId: 'file-message-image',
        topicId: topic.id,
      });

      const [root] = await service.trashMessages([messageId]);
      await service.purge([root.id]);

      expect(await fileIds(['file-message-image'])).toEqual([]);
      expect(deletedKeys).toEqual(['files/file-message-image.png']);
    });

    it('keeps an image another message or a Work still shows', async () => {
      const agent = await agentModel.create({ title: 'Coder' });
      const topic = await topicModel.create({ agentId: agent.id, title: 't' });
      const kept = await topicModel.create({ agentId: agent.id, title: 'kept' });
      await addFile('file-copied-image', { source: FileSource.ToolResult });
      await addFile('file-collected-image', { source: FileSource.ToolResult });
      await addToolResultImage({
        agentId: agent.id,
        fileId: 'file-copied-image',
        topicId: topic.id,
      });
      await addToolResultImage({
        agentId: agent.id,
        fileId: 'file-copied-image',
        topicId: kept.id,
      });
      await addToolResultImage({
        agentId: agent.id,
        fileId: 'file-collected-image',
        topicId: topic.id,
      });
      await serverDB.insert(works).values({
        id: 'work-collection',
        resourceType: 'collection',
        title: 'Moodboard',
        toolIdentifier: 'lobehub-cli',
        toolName: 'work',
        type: 'collection',
        userId,
        visibility: 'private',
      });
      await serverDB.insert(workVersions).values({
        changeType: 'created',
        metadata: { collection: { items: [{ fileId: 'file-collected-image', url: 'u' }] } },
        toolIdentifier: 'lobehub-cli',
        toolName: 'work',
        version: 1,
        workId: 'work-collection',
      });

      const [root] = await service.trashTopics([topic.id]);
      await service.purge([root.id]);

      expect(await fileIds(['file-copied-image', 'file-collected-image'])).toEqual(
        expect.arrayContaining(['file-copied-image', 'file-collected-image']),
      );
      expect(deletedKeys).toEqual([]);
    });
  });

  describe('agent document trash sweep', () => {
    it('purges agent documents trashed longer than the retention window with their uploads', async () => {
      const agent = await agentModel.create({ title: 'Writer' });
      const expired = await addAgentDocument(agent.id, 'file-expired-doc');
      const recent = await addAgentDocument(agent.id, 'file-recent-doc');
      await serverDB
        .update(agentDocuments)
        .set({ deletedAt: new Date(Date.now() - TRASH_RETENTION_MS - 1000) })
        .where(eq(agentDocuments.id, expired.bindingId));
      await serverDB
        .update(agentDocuments)
        .set({ deletedAt: new Date() })
        .where(eq(agentDocuments.id, recent.bindingId));

      await TrashService.sweepExpired(serverDB);

      expect(
        await serverDB
          .select({ id: documents.id })
          .from(documents)
          .where(inArray(documents.id, [expired.documentId, recent.documentId])),
      ).toEqual([{ id: recent.documentId }]);
      expect(await fileIds(['file-expired-doc', 'file-recent-doc'])).toEqual(['file-recent-doc']);
      expect(deletedKeys).toEqual(['files/file-expired-doc.png']);
    });

    it('erases at least one expired document a tick after the roots spent the time budget, the rest next tick', async () => {
      const agent = await agentModel.create({ title: 'Writer' });
      const topic = await topicModel.create({ title: 'expired' });
      await service.trashTopics([topic.id]);
      await serverDB.update(trashItems).set({ expiresAt: new Date(Date.now() - 1000) });
      const first = await addAgentDocument(agent.id, 'file-doc-1');
      const second = await addAgentDocument(agent.id, 'file-doc-2');
      await serverDB
        .update(agentDocuments)
        .set({ deletedAt: new Date(Date.now() - TRASH_RETENTION_MS - 1000) })
        .where(inArray(agentDocuments.id, [first.bindingId, second.bindingId]));
      const remaining = () =>
        serverDB
          .select({ id: documents.id })
          .from(documents)
          .where(inArray(documents.id, [first.documentId, second.documentId]));

      // The expired topic takes the whole budget; one document still goes.
      expect(
        await withClockPastBudgetAfterFirstRead(() => TrashService.sweepExpired(serverDB)),
      ).toMatchObject({ failed: 0, purged: 2 });
      expect(await remaining()).toHaveLength(1);

      expect(await TrashService.sweepExpired(serverDB)).toMatchObject({ failed: 0, purged: 1 });
      expect(await remaining()).toEqual([]);
    });
  });
});
