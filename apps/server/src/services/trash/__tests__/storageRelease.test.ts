// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { FileSource } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';
import { FileModel } from '@/database/models/file';
import {
  agentDocuments,
  agentShares,
  documents,
  files,
  globalFiles,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { TrashService } from '../index';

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
let fileModel: FileModel;

beforeEach(async () => {
  deletedKeys.length = 0;
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
  await serverDB.insert(users).values({ id: userId });
  service = new TrashService(serverDB, userId);
  agentModel = new AgentModel(serverDB, userId);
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
  });
});
