// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { documents, files, topics, works, workspaces } from '../../../schemas';
import { AgentDocumentModel } from '../../agentDocuments';
import { ArtboardModel } from '../../artboard';
import { TaskModel } from '../../task';
import { WorkModel } from '..';
import {
  agentId,
  cleanupWorkTestData,
  expectDocumentSummaryItem,
  expectTaskSummaryItem,
  seedWorkTestData,
  serverDB,
  topicId,
  userId,
  userId2,
} from './_fixtures';

beforeEach(seedWorkTestData);
afterEach(cleanupWorkTestData);

/**
 * Register N task works sequentially so their `works.updatedAt` timestamps
 * differ, giving the keyset cursor a deterministic order to page over. Returns
 * the created works newest-first (registration order reversed) to mirror the
 * `desc(updatedAt)` list ordering.
 */
const seedTaskWorks = async (workModel: WorkModel, taskModel: TaskModel, count: number) => {
  const works = [];
  for (let index = 0; index < count; index += 1) {
    const task = await taskModel.create({
      instruction: `Task ${index}`,
      name: `Task ${index}`,
    });
    const work = await workModel.registerTask({
      changeType: 'created',
      rootOperationId: `op-workspace-${index}`,
      toolName: 'createTask',
      toolIdentifier: 'lobe-task',
      toolCallId: `tool-call-workspace-${index}`,
      taskId: task.id,
      topicId,
    });
    works.push(work!);
  }
  return works.reverse();
};

describe('WorkModel · listByWorkspace', () => {
  it('lists works across topics and types, newest first', async () => {
    const otherTopicId = 'work-test-other-topic-id';
    await serverDB.insert(topics).values({ id: otherTopicId, userId });

    const taskModel = new TaskModel(serverDB, userId);
    const agentDocumentModel = new AgentDocumentModel(serverDB, userId);
    const workModel = new WorkModel(serverDB, userId);

    const firstTask = await taskModel.create({ instruction: 'First', name: 'First task' });
    const firstWork = await workModel.registerTask({
      changeType: 'created',
      rootOperationId: 'op-cross-1',
      toolName: 'createTask',
      toolIdentifier: 'lobe-task',
      toolCallId: 'tool-call-cross-1',
      taskId: firstTask.id,
      topicId,
    });

    const doc = await agentDocumentModel.create(agentId, 'cross.md', 'Cross body', {
      title: 'Cross doc',
    });
    const docWork = await workModel.registerDocument({
      agentDocumentId: doc.id,
      agentId,
      documentId: doc.documentId,
      changeType: 'created',
      rootOperationId: 'op-cross-doc',
      toolName: 'createDocument',
      toolIdentifier: 'lobe-agent-documents',
      toolCallId: 'tool-call-cross-doc',
      // Deliberately on a different topic to prove the query is cross-topic.
      topicId: otherTopicId,
    });

    const { items, nextCursor } = await workModel.listByWorkspace({});

    expect(nextCursor).toBeNull();
    expect(items.map((item) => item.id)).toEqual([docWork!.id, firstWork!.id]);
    expect(expectDocumentSummaryItem(items[0]).title).toBe('Cross doc');
    expect(expectTaskSummaryItem(items[1]).task.name).toBe('First task');
  });

  it('narrows to a single type when `type` is given', async () => {
    const taskModel = new TaskModel(serverDB, userId);
    const agentDocumentModel = new AgentDocumentModel(serverDB, userId);
    const workModel = new WorkModel(serverDB, userId);

    const task = await taskModel.create({ instruction: 'Typed', name: 'Typed task' });
    await workModel.registerTask({
      changeType: 'created',
      rootOperationId: 'op-typed-task',
      toolName: 'createTask',
      toolIdentifier: 'lobe-task',
      toolCallId: 'tool-call-typed-task',
      taskId: task.id,
      topicId,
    });

    const doc = await agentDocumentModel.create(agentId, 'typed.md', 'Typed body', {
      title: 'Typed doc',
    });
    const docWork = await workModel.registerDocument({
      agentDocumentId: doc.id,
      agentId,
      documentId: doc.documentId,
      changeType: 'created',
      rootOperationId: 'op-typed-doc',
      toolName: 'createDocument',
      toolIdentifier: 'lobe-agent-documents',
      toolCallId: 'tool-call-typed-doc',
      topicId,
    });

    const { items } = await workModel.listByWorkspace({ type: 'document' });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(docWork!.id);
    expect(items[0].type).toBe('document');
  });

  it('narrows to Works produced by one agent', async () => {
    const taskModel = new TaskModel(serverDB, userId);
    const workModel = new WorkModel(serverDB, userId);
    const firstTask = await taskModel.create({ instruction: 'First', name: 'First task' });
    const secondTask = await taskModel.create({ instruction: 'Second', name: 'Second task' });
    const firstWork = await workModel.registerTask({
      changeType: 'created',
      rootOperationId: 'op-agent-filter-1',
      toolCallId: 'tool-call-agent-filter-1',
      toolIdentifier: 'lobe-task',
      toolName: 'createTask',
      taskId: firstTask.id,
      topicId,
    });
    await workModel.registerTask({
      changeType: 'created',
      rootOperationId: 'op-agent-filter-2',
      toolCallId: 'tool-call-agent-filter-2',
      toolIdentifier: 'lobe-task',
      toolName: 'createTask',
      taskId: secondTask.id,
      topicId,
    });

    await serverDB.update(works).set({ originAgentId: agentId }).where(eq(works.id, firstWork!.id));

    const { items } = await workModel.listByWorkspace({
      originAgentId: agentId,
    });

    expect(items.map((item) => item.id)).toEqual([firstWork!.id]);
  });

  it('pages over the keyset cursor without gaps or overlaps', async () => {
    const taskModel = new TaskModel(serverDB, userId);
    const workModel = new WorkModel(serverDB, userId);
    const expected = await seedTaskWorks(workModel, taskModel, 5);

    const firstPage = await workModel.listByWorkspace({ limit: 2 });
    expect(firstPage.items.map((item) => item.id)).toEqual(expected.slice(0, 2).map((w) => w.id));
    expect(firstPage.nextCursor).toBeTruthy();

    const secondPage = await workModel.listByWorkspace({ cursor: firstPage.nextCursor, limit: 2 });
    expect(secondPage.items.map((item) => item.id)).toEqual(expected.slice(2, 4).map((w) => w.id));
    expect(secondPage.nextCursor).toBeTruthy();

    const thirdPage = await workModel.listByWorkspace({ cursor: secondPage.nextCursor, limit: 2 });
    expect(thirdPage.items.map((item) => item.id)).toEqual(expected.slice(4).map((w) => w.id));
    // Last page is short (1 of 2), so there is no further cursor.
    expect(thirdPage.nextCursor).toBeNull();
  });

  it('does not expose another owner works', async () => {
    const otherTopicId = 'work-test-other-owner-topic';
    await serverDB.insert(topics).values({ id: otherTopicId, userId: userId2 });

    const otherTaskModel = new TaskModel(serverDB, userId2);
    const otherWorkModel = new WorkModel(serverDB, userId2);
    const workModel = new WorkModel(serverDB, userId);

    const otherTask = await otherTaskModel.create({ instruction: 'Private', name: 'Private task' });
    await otherWorkModel.registerTask({
      changeType: 'created',
      rootOperationId: 'op-private',
      toolName: 'createTask',
      toolIdentifier: 'lobe-task',
      toolCallId: 'tool-call-private',
      taskId: otherTask.id,
      topicId: otherTopicId,
    });

    const { items } = await workModel.listByWorkspace({});
    expect(items).toEqual([]);
  });

  it('keeps workspace external Works private to their registrant', async () => {
    const workspaceId = 'work-test-external-workspace';
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'External Work Test Workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });

    const ownerWorks = new WorkModel(serverDB, userId, workspaceId);
    const memberWorks = new WorkModel(serverDB, userId2, workspaceId);
    const work = await ownerWorks.registerExternal({
      changeType: 'created',
      identifier: 'lobehub/lobehub#42',
      resourceId: 'lobehub/lobehub#42',
      resourceType: 'github_issue',
      toolCallId: 'tool-call-private-external',
      toolIdentifier: 'github',
      toolName: 'create_issue',
    });

    expect(work).toMatchObject({ userId, visibility: 'private' });
    expect((await ownerWorks.listByWorkspace({})).items).toHaveLength(1);
    expect((await memberWorks.listByWorkspace({})).items).toHaveLength(0);
  });

  it('shows a workspace artboard Work to members unless its task is private', async () => {
    const workspaceId = 'work-test-artboard-workspace';
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'Artboard Work Test Workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });

    const taskModel = new TaskModel(serverDB, userId, workspaceId);
    const artboardModel = new ArtboardModel(serverDB, userId, workspaceId);
    const ownerWorks = new WorkModel(serverDB, userId, workspaceId);
    const memberWorks = new WorkModel(serverDB, userId2, workspaceId);
    const register = async (visibility: 'private' | 'public') => {
      const task = await taskModel.create({ instruction: visibility, visibility });
      const board = await artboardModel.create({ taskId: task.id, title: `${visibility} board` });
      return ownerWorks.registerArtboard({
        artboardId: board.id,
        changeType: 'created',
        title: board.title,
        toolIdentifier: 'builtin-artboard',
        toolName: 'createArtboard',
      });
    };
    const publicWork = await register('public');
    const privateWork = await register('private');

    const listIds = async (model: WorkModel) =>
      (await model.listByWorkspace({ includeArtboardWorks: true, type: 'artboard' })).items.map(
        (work) => work.id,
      );
    const ownerIds = await listIds(ownerWorks);
    const memberIds = await listIds(memberWorks);
    expect(ownerIds.sort()).toEqual([privateWork.id, publicWork.id].sort());
    expect(memberIds).toEqual([publicWork.id]);
  });

  it('separates private and public Works for the Resources mode switch', async () => {
    const workspaceId = 'work-test-gallery-visibility-workspace';
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'Gallery Visibility Test Workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });

    const taskModel = new TaskModel(serverDB, userId, workspaceId);
    const workModel = new WorkModel(serverDB, userId, workspaceId);
    const privateTask = await taskModel.create({
      instruction: 'Private gallery task',
      name: 'Private gallery task',
      visibility: 'private',
    });
    const publicTask = await taskModel.create({
      instruction: 'Public gallery task',
      name: 'Public gallery task',
      visibility: 'public',
    });
    const privateWork = await workModel.registerTask({
      changeType: 'created',
      rootOperationId: 'op-gallery-private',
      taskId: privateTask.id,
      toolCallId: 'tool-call-gallery-private',
      toolIdentifier: 'lobe-task',
      toolName: 'createTask',
      topicId,
    });
    const publicWork = await workModel.registerTask({
      changeType: 'created',
      rootOperationId: 'op-gallery-public',
      taskId: publicTask.id,
      toolCallId: 'tool-call-gallery-public',
      toolIdentifier: 'lobe-task',
      toolName: 'createTask',
      topicId,
    });

    const combined = await workModel.listByWorkspace({});
    const privateOnly = await workModel.listByWorkspace({ visibility: 'private' });
    const publicOnly = await workModel.listByWorkspace({ visibility: 'public' });

    expect(combined.items.map((item) => item.id).sort()).toEqual(
      [privateWork!.id, publicWork!.id].sort(),
    );
    expect(privateOnly.items.map((item) => item.id)).toEqual([privateWork!.id]);
    expect(publicOnly.items.map((item) => item.id)).toEqual([publicWork!.id]);
  });

  it('hides an orphaned task work whose task was deleted without the tool', async () => {
    const taskModel = new TaskModel(serverDB, userId);
    const workModel = new WorkModel(serverDB, userId);
    const task = await taskModel.create({ instruction: 'Orphan', name: 'Orphan task' });

    await workModel.registerTask({
      changeType: 'created',
      rootOperationId: 'op-orphan-workspace',
      toolName: 'createTask',
      toolIdentifier: 'lobe-task',
      toolCallId: 'tool-call-orphan-workspace',
      taskId: task.id,
      topicId,
    });

    // UI/CLI delete (no tool dispatch) leaves the Work row orphaned; the
    // gallery drops it instead of rendering a dead card.
    await taskModel.delete(task.id);

    const { items } = await workModel.listByWorkspace({});
    expect(items).toHaveLength(0);
    expect(await serverDB.select().from(works)).toHaveLength(1);
  });
});

describe('WorkModel · listByWorkspace orphan filtering', () => {
  const registerDocumentWork = async (workModel: WorkModel) => {
    const doc = await new AgentDocumentModel(serverDB, userId).create(
      agentId,
      'orphan.md',
      'Orphan body',
      { title: 'Orphan doc' },
    );
    await workModel.registerDocument({
      agentDocumentId: doc.id,
      agentId,
      changeType: 'created',
      documentId: doc.documentId,
      rootOperationId: 'op-orphan-doc',
      toolCallId: 'tool-call-orphan-doc',
      toolIdentifier: 'lobe-agent-documents',
      toolName: 'createDocument',
      topicId,
    });
    return doc.documentId;
  };

  const registerFileWork = (workModel: WorkModel, fileId?: string) =>
    workModel.registerFile({
      agentId,
      filePath: '/mnt/data/deck.pptx',
      metadata: { filePath: '/mnt/data/deck.pptx', ...(fileId ? { fileId } : {}) },
      rootOperationId: 'op-orphan-file',
      title: 'deck.pptx',
      toolCallId: 'op:op-orphan-file',
      toolIdentifier: 'lobe-cloud-sandbox',
      toolName: 'writeFile',
      topicId,
      userId,
    });

  const insertFile = (id: string) =>
    serverDB.insert(files).values({
      fileType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      id,
      name: 'deck.pptx',
      size: 2048,
      url: `files/${id}.pptx`,
      userId,
    });

  it('hides a document work whose document was hard-deleted', async () => {
    const workModel = new WorkModel(serverDB, userId);
    const documentId = await registerDocumentWork(workModel);
    expect((await workModel.listByWorkspace({})).items).toHaveLength(1);

    await serverDB.delete(documents).where(eq(documents.id, documentId));

    expect((await workModel.listByWorkspace({})).items).toHaveLength(0);
    // Hidden, not deleted: the Work row and its history survive.
    expect(await serverDB.select().from(works)).toHaveLength(1);
  });

  it('hides a document work while its document is in the recycle bin and restores it after', async () => {
    const workModel = new WorkModel(serverDB, userId);
    const documentId = await registerDocumentWork(workModel);

    await serverDB
      .update(documents)
      .set({ deletedAt: new Date(), isDeleted: true })
      .where(eq(documents.id, documentId));
    expect((await workModel.listByWorkspace({})).items).toHaveLength(0);

    await serverDB
      .update(documents)
      .set({ deletedAt: null, isDeleted: null })
      .where(eq(documents.id, documentId));
    expect((await workModel.listByWorkspace({})).items).toHaveLength(1);
  });

  it('keeps a file work whose persisted file is live', async () => {
    const workModel = new WorkModel(serverDB, userId);
    await insertFile('work-test-live-file');
    await registerFileWork(workModel, 'work-test-live-file');

    const { items } = await workModel.listByWorkspace({ includeFileWorks: true });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: 'deck.pptx', type: 'file' });
  });

  it('hides a file work whose persisted file was deleted or trashed', async () => {
    const workModel = new WorkModel(serverDB, userId);
    await insertFile('work-test-gone-file');
    await registerFileWork(workModel, 'work-test-gone-file');

    await serverDB
      .update(files)
      .set({ deletedAt: new Date(), isDeleted: true })
      .where(eq(files.id, 'work-test-gone-file'));
    expect((await workModel.listByWorkspace({ includeFileWorks: true })).items).toHaveLength(0);

    await serverDB.delete(files).where(eq(files.id, 'work-test-gone-file'));
    expect((await workModel.listByWorkspace({ includeFileWorks: true })).items).toHaveLength(0);
    expect(await serverDB.select().from(works)).toHaveLength(1);
  });

  it('keeps a file work that was never uploaded (no fileId to check)', async () => {
    const workModel = new WorkModel(serverDB, userId);
    await registerFileWork(workModel);

    expect((await workModel.listByWorkspace({ includeFileWorks: true })).items).toHaveLength(1);
  });
});
