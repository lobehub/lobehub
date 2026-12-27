// @vitest-environment node
import {
  agentShareWorkAccessScope,
  type CollectionWorkItem,
  type GoalReportMetadata,
} from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agents, documents, projects, tasks, topics, works, workspaces } from '../../../schemas';
import { AgentDocumentModel } from '../../agentDocuments';
import { ArtboardModel } from '../../artboard';
import { TaskModel } from '../../task';
import { WorkModel } from '..';
import {
  agentId,
  cleanupWorkTestData,
  seedWorkTestData,
  serverDB,
  threadId,
  topicId,
  userId,
  userId2,
} from './_fixtures';

beforeEach(seedWorkTestData);
afterEach(cleanupWorkTestData);

const listHasWorks = async (
  model: WorkModel,
  params: Parameters<WorkModel['existsByRootOperation']>[0],
) =>
  (
    await model.listByRootOperation({
      ...params,
      ...(params.includeArtboardWorks !== undefined
        ? { includeArtboardWorks: params.includeArtboardWorks }
        : {}),
      ...(params.includeFileWorks !== undefined
        ? { includeFileWorks: params.includeFileWorks }
        : {}),
    })
  ).length > 0;

const goalMetadata: GoalReportMetadata = {
  chapters: [],
  graphCursor: 'exists-goal-cursor',
  headline: 'Goal report',
  nextSteps: [],
};

describe('WorkModel · existsByRootOperation', () => {
  it('matches listByRootOperation for every listable Work type in one query', async () => {
    const model = new WorkModel(serverDB, userId);
    const taskModel = new TaskModel(serverDB, userId);
    const agentDocumentModel = new AgentDocumentModel(serverDB, userId);

    const task = await taskModel.create({ instruction: 'Task instruction', name: 'Task name' });
    await model.registerTask({
      changeType: 'created',
      rootOperationId: 'op-exists-task',
      taskId: task.id,
      toolCallId: 'call-exists-task',
      toolIdentifier: 'lobe-task',
      toolName: 'createTask',
      topicId,
    });

    const document = await agentDocumentModel.create(agentId, 'exists.md', 'Body', {
      title: 'Document',
    });
    await model.registerDocument({
      agentDocumentId: document.id,
      agentId,
      changeType: 'created',
      documentId: document.documentId,
      rootOperationId: 'op-exists-document',
      toolCallId: 'call-exists-document',
      toolIdentifier: 'lobe-agent-documents',
      toolName: 'createDocument',
      topicId,
    });

    await model.registerExternal({
      changeType: 'created',
      identifier: 'EXISTS-1',
      patchFields: ['identifier', 'title'],
      resourceId: 'exists-issue-1',
      resourceType: 'linear_issue',
      rootOperationId: 'op-exists-external',
      title: 'External',
      toolCallId: 'call-exists-external',
      toolIdentifier: 'linear',
      toolName: 'save_issue',
      topicId,
    });

    await model.registerFile({
      agentId,
      filePath: '/mnt/data/exists.pptx',
      metadata: {
        fileId: 'file-exists-by-op',
        filePath: '/mnt/data/exists.pptx',
        fileSize: 1,
        fileUrl: 'https://cdn.example.com/exists.pptx',
      },
      rootOperationId: 'op-exists-file',
      threadId,
      title: 'exists.pptx',
      toolCallId: 'op:op-exists-file',
      toolIdentifier: 'lobe-cloud-sandbox',
      toolName: 'writeFile',
      topicId,
      userId,
    });

    await model.registerCanvas({
      canvasId: 'cvs_exists_by_op',
      metadata: {
        entry: 'index.html',
        fileCount: 1,
        manifestKey: 'canvas/exists/manifests/a.json',
        runtimeMajor: 1,
        totalSize: 1,
      },
      rootOperationId: 'op-exists-canvas',
      title: 'Canvas',
      toolCallId: 'call-exists-canvas',
      toolIdentifier: 'lobe-canvas',
      toolName: 'createCanvas',
      topicId,
    });

    const image = (n: number): CollectionWorkItem => ({
      fileId: `file-exists-collection-${n}`,
      mimeType: 'image/png',
      url: `https://cdn.example.com/${n}.png`,
    });
    await model.createAgentWork(
      {
        agentId,
        messageId: null,
        operationId: 'op-exists-collection',
        threadId,
        toolCallId: 'call-exists-collection',
        toolIdentifier: 'builtin-work',
        topicId,
        userId,
      },
      { items: [image(1)], title: 'Collection', type: 'collection' },
    );

    const operationIds = [
      'op-exists-task',
      'op-exists-document',
      'op-exists-external',
      'op-exists-file',
      'op-exists-canvas',
      'op-exists-collection',
    ];
    for (const rootOperationId of operationIds) {
      expect(
        await listHasWorks(model, { includeFileWorks: true, rootOperationId }),
        rootOperationId,
      ).toBe(true);
      expect(
        await model.existsByRootOperation({ includeFileWorks: true, rootOperationId }),
        rootOperationId,
      ).toBe(true);
    }

    const selectSpy = vi.spyOn(serverDB, 'select');
    try {
      expect(
        await model.existsByRootOperation({
          includeFileWorks: true,
          rootOperationId: 'op-exists-task',
        }),
      ).toBe(true);
      expect(selectSpy).toHaveBeenCalledTimes(1);
    } finally {
      selectSpy.mockRestore();
    }

    expect(await model.existsByRootOperation({ rootOperationId: 'op-missing' })).toBe(false);
    expect(await model.existsByRootOperation({ rootOperationId: null })).toBe(false);
  });

  it('hides gated and unlisted Work types exactly like listByRootOperation', async () => {
    const model = new WorkModel(serverDB, userId);

    await model.registerFile({
      agentId,
      filePath: '/mnt/data/gated.pptx',
      metadata: {
        fileId: 'file-gated-by-op',
        filePath: '/mnt/data/gated.pptx',
        fileSize: 1,
        fileUrl: 'https://cdn.example.com/gated.pptx',
      },
      rootOperationId: 'op-exists-gated-file',
      title: 'gated.pptx',
      toolCallId: 'op:op-exists-gated-file',
      toolIdentifier: 'lobe-cloud-sandbox',
      toolName: 'writeFile',
      topicId,
      userId,
    });
    expect(await model.existsByRootOperation({ rootOperationId: 'op-exists-gated-file' })).toBe(
      false,
    );
    expect(await listHasWorks(model, { rootOperationId: 'op-exists-gated-file' })).toBe(false);

    const projectId = 'exists-artboard-project';
    const taskId = 'exists-artboard-task';
    await serverDB.insert(projects).values({ id: projectId, name: 'Project', userId });
    await serverDB.insert(tasks).values({
      createdByUserId: userId,
      id: taskId,
      identifier: 'EXISTS-ARTBOARD',
      instruction: 'Design board',
      seq: 1,
    });
    const board = await new ArtboardModel(serverDB, userId).create({
      projectId,
      taskId,
      title: 'Board',
    });
    await model.registerArtboard({
      agentId,
      artboardId: board.id,
      changeType: 'created',
      projectId,
      rootOperationId: 'op-exists-artboard',
      title: 'Board',
      toolCallId: 'call-exists-artboard',
      toolIdentifier: 'builtin-artboard',
      toolName: 'createArtboard',
      topicId,
    });

    expect(
      await model.existsByRootOperation({
        includeFileWorks: true,
        rootOperationId: 'op-exists-artboard',
      }),
    ).toBe(false);
    expect(
      await listHasWorks(model, {
        includeFileWorks: true,
        rootOperationId: 'op-exists-artboard',
      }),
    ).toBe(false);
    expect(
      await model.existsByRootOperation({
        includeArtboardWorks: true,
        includeFileWorks: true,
        rootOperationId: 'op-exists-artboard',
      }),
    ).toBe(true);
    expect(
      await listHasWorks(model, {
        includeArtboardWorks: true,
        includeFileWorks: true,
        rootOperationId: 'op-exists-artboard',
      }),
    ).toBe(true);

    await model.registerGoalReport({
      content: '# Goal',
      goalId: 'exists-goal',
      metadata: goalMetadata,
      rootOperationId: 'op-exists-goal-report',
      title: 'Goal report',
      toolCallId: 'op:op-exists-goal-report',
      toolIdentifier: 'builtin-goal',
      toolName: 'submitGoalReport',
      topicId,
    });
    expect(
      await model.existsByRootOperation({
        includeArtboardWorks: true,
        includeFileWorks: true,
        rootOperationId: 'op-exists-goal-report',
      }),
    ).toBe(false);
  });

  it("does not see another user's Work under the same root operation", async () => {
    const model = new WorkModel(serverDB, userId);
    const otherModel = new WorkModel(serverDB, userId2);

    await otherModel.registerExternal({
      changeType: 'created',
      identifier: 'OTHER-1',
      patchFields: ['identifier', 'title'],
      resourceId: 'exists-other-issue',
      resourceType: 'linear_issue',
      rootOperationId: 'op-exists-other-user',
      title: 'Other user issue',
      toolCallId: 'call-exists-other-user',
      toolIdentifier: 'linear',
      toolName: 'save_issue',
      topicId,
    });

    expect(
      await model.existsByRootOperation({
        includeFileWorks: true,
        rootOperationId: 'op-exists-other-user',
      }),
    ).toBe(false);
    expect(
      await listHasWorks(model, {
        includeFileWorks: true,
        rootOperationId: 'op-exists-other-user',
      }),
    ).toBe(false);
    expect(
      await otherModel.existsByRootOperation({
        includeFileWorks: true,
        rootOperationId: 'op-exists-other-user',
      }),
    ).toBe(true);
  });

  it('scopes workspace Works to the workspace and their visibility like listByRootOperation', async () => {
    const workspaceId = 'exists-workspace';
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'Exists workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    await serverDB.update(agents).set({ workspaceId }).where(eq(agents.id, agentId));
    await serverDB.update(topics).set({ workspaceId }).where(eq(topics.id, topicId));

    const owner = new WorkModel(serverDB, userId, workspaceId);
    const teammate = new WorkModel(serverDB, userId2, workspaceId);
    const canvasParams = {
      canvasId: 'cvs_exists_workspace',
      metadata: {
        entry: 'index.html',
        fileCount: 1,
        manifestKey: 'canvas/exists-workspace/manifests/a.json',
        runtimeMajor: 1 as const,
        totalSize: 1,
      },
      title: 'Workspace canvas',
      toolCallId: 'call-exists-workspace',
      toolIdentifier: 'lobe-canvas',
      toolName: 'createCanvas',
      topicId,
    };

    await owner.registerCanvas({
      ...canvasParams,
      rootOperationId: 'op-exists-workspace-public',
      visibility: 'public',
    });
    await owner.registerCanvas({
      ...canvasParams,
      canvasId: 'cvs_exists_workspace_private',
      rootOperationId: 'op-exists-workspace-private',
      visibility: 'private',
    });

    for (const visibility of ['public', 'private'] as const) {
      const rootOperationId = `op-exists-workspace-${visibility}`;
      expect(await owner.existsByRootOperation({ includeFileWorks: true, rootOperationId })).toBe(
        true,
      );
      expect(await owner.existsByRootOperation({ includeFileWorks: true, rootOperationId })).toBe(
        await listHasWorks(owner, { includeFileWorks: true, rootOperationId }),
      );
      expect(
        await teammate.existsByRootOperation({ includeFileWorks: true, rootOperationId }),
      ).toBe(visibility === 'public');
      expect(
        await teammate.existsByRootOperation({ includeFileWorks: true, rootOperationId }),
      ).toBe(await listHasWorks(teammate, { includeFileWorks: true, rootOperationId }));
    }
  });

  it('hides private task and document Works from a workspace member exactly like the list query', async () => {
    const workspaceId = 'exists-guard-workspace';
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'Guard workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    await serverDB.update(agents).set({ workspaceId }).where(eq(agents.id, agentId));
    await serverDB.update(topics).set({ workspaceId }).where(eq(topics.id, topicId));

    const owner = new WorkModel(serverDB, userId, workspaceId);
    const teammate = new WorkModel(serverDB, userId2, workspaceId);

    const task = await new TaskModel(serverDB, userId, workspaceId).create({
      instruction: 'Private task',
      name: 'Private task',
    });
    await serverDB.update(tasks).set({ visibility: 'private' }).where(eq(tasks.id, task.id));
    await owner.registerTask({
      changeType: 'created',
      rootOperationId: 'op-exists-private-task',
      taskId: task.id,
      toolCallId: 'call-exists-private-task',
      toolIdentifier: 'lobe-task',
      toolName: 'createTask',
      topicId,
    });

    const document = await new AgentDocumentModel(serverDB, userId, workspaceId).create(
      agentId,
      'private.md',
      'Body',
    );
    await serverDB
      .update(documents)
      .set({ visibility: 'private' })
      .where(eq(documents.id, document.documentId));
    await owner.registerDocument({
      agentDocumentId: document.id,
      agentId,
      changeType: 'created',
      documentId: document.documentId,
      rootOperationId: 'op-exists-private-document',
      toolCallId: 'call-exists-private-document',
      toolIdentifier: 'lobe-agent-documents',
      toolName: 'createDocument',
      topicId,
    });

    for (const rootOperationId of ['op-exists-private-task', 'op-exists-private-document']) {
      expect(await owner.existsByRootOperation({ includeFileWorks: true, rootOperationId })).toBe(
        true,
      );
      expect(
        await teammate.existsByRootOperation({ includeFileWorks: true, rootOperationId }),
      ).toBe(false);
      expect(
        await teammate.existsByRootOperation({ includeFileWorks: true, rootOperationId }),
      ).toBe(await listHasWorks(teammate, { includeFileWorks: true, rootOperationId }));
    }
  });

  it('fences share-scoped Works off from the ordinary and other visitor scopes', async () => {
    const provenance = {
      shareId: 'share-exists',
      topicId,
      visitorUserId: 'visitor-exists',
    };
    const shareModel = new WorkModel(
      serverDB,
      userId,
      undefined,
      agentShareWorkAccessScope(provenance),
    );
    const otherVisitor = new WorkModel(
      serverDB,
      userId,
      undefined,
      agentShareWorkAccessScope({ ...provenance, topicId: 'other-share-topic' }),
    );
    const ordinary = new WorkModel(serverDB, userId);

    await shareModel.registerExternal({
      changeType: 'created',
      identifier: 'SHARE-1',
      patchFields: ['identifier', 'title'],
      resourceId: 'exists-share-issue',
      resourceType: 'linear_issue',
      rootOperationId: 'op-exists-share',
      title: 'Share issue',
      toolCallId: 'call-exists-share',
      toolIdentifier: 'linear',
      toolName: 'save_issue',
      topicId,
    });

    expect(
      await ordinary.existsByRootOperation({
        includeFileWorks: true,
        rootOperationId: 'op-exists-share',
      }),
    ).toBe(false);
    expect(
      await listHasWorks(ordinary, {
        includeFileWorks: true,
        rootOperationId: 'op-exists-share',
      }),
    ).toBe(false);
    expect(
      await otherVisitor.existsByRootOperation({
        includeFileWorks: true,
        rootOperationId: 'op-exists-share',
      }),
    ).toBe(false);
    expect(
      await shareModel.existsByRootOperation({
        includeFileWorks: true,
        rootOperationId: 'op-exists-share',
      }),
    ).toBe(true);
  });

  it('ignores a soft-deleted Work exactly like listByRootOperation', async () => {
    const model = new WorkModel(serverDB, userId);
    const work = await model.registerExternal({
      changeType: 'created',
      identifier: 'DELETED-1',
      patchFields: ['identifier', 'title'],
      resourceId: 'exists-deleted-issue',
      resourceType: 'linear_issue',
      rootOperationId: 'op-exists-deleted',
      title: 'Deleted issue',
      toolCallId: 'call-exists-deleted',
      toolIdentifier: 'linear',
      toolName: 'save_issue',
      topicId,
    });

    expect(await model.existsByRootOperation({ rootOperationId: 'op-exists-deleted' })).toBe(true);
    await serverDB.update(works).set({ isDeleted: true }).where(eq(works.id, work!.id));
    expect(await model.existsByRootOperation({ rootOperationId: 'op-exists-deleted' })).toBe(false);
    expect(await model.listByRootOperation({ rootOperationId: 'op-exists-deleted' })).toEqual([]);
  });
});
