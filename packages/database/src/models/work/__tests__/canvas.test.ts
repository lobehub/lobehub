// @vitest-environment node
import type { RegisterCanvasWorkParams } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { agents, topics, works, workspaces } from '../../../schemas';
import { WorkModel } from '..';
import {
  agentId,
  agentId2,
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

const params = (overrides: Partial<RegisterCanvasWorkParams> = {}): RegisterCanvasWorkParams => ({
  agentId,
  canvasId: 'cvs_cost',
  description: 'Total cost up 23%',
  metadata: {
    entry: 'index.html',
    fileCount: 2,
    manifestKey: 'canvas/u/cvs_cost/manifests/a.json',
    runtimeMajor: 1,
    totalSize: 4096,
  },
  rootOperationId: 'op-canvas-1',
  threadId,
  title: 'October cost report',
  toolCallId: 'call-canvas-1',
  toolIdentifier: 'lobe-canvas',
  toolName: 'createCanvas',
  topicId,
  ...overrides,
});

describe('WorkModel · canvas', () => {
  describe('workspace visibility', () => {
    const workspaceId = 'canvas-visibility-workspace';

    beforeEach(async () => {
      await serverDB.insert(workspaces).values({
        id: workspaceId,
        name: 'Canvas workspace',
        primaryOwnerId: userId,
        slug: workspaceId,
      });
      await serverDB.update(agents).set({ workspaceId }).where(eq(agents.id, agentId));
      await serverDB.update(topics).set({ workspaceId }).where(eq(topics.id, topicId));
    });

    it.each(['public', 'private'] as const)(
      'inherits the creating agent’s %s visibility for teammate reads and galleries',
      async (visibility) => {
        await serverDB.update(agents).set({ visibility }).where(eq(agents.id, agentId));
        const owner = new WorkModel(serverDB, userId, workspaceId);
        const teammate = new WorkModel(serverDB, userId2, workspaceId);

        const work = await owner.registerCanvas(params());

        expect((await owner.findCanvas('cvs_cost'))?.work.id).toBe(work.id);
        expect((await teammate.findCanvas('cvs_cost'))?.work.id).toBe(
          visibility === 'public' ? work.id : undefined,
        );
        const gallery = await teammate.listByWorkspace({ includeFileWorks: true });
        expect(gallery.items.map((item) => item.id)).toEqual(
          visibility === 'public' ? [work.id] : [],
        );
        const summaries = await teammate.listSummariesByRootOperations({
          includeFileWorks: true,
          rootOperationIds: ['op-canvas-1'],
        });
        expect(summaries['op-canvas-1'].map((item) => item.id)).toEqual(
          visibility === 'public' ? [work.id] : [],
        );
      },
    );

    it.each(['public', 'private'] as const)(
      'keeps an existing %s canvas’s visibility when the agent changes',
      async (visibility) => {
        const owner = new WorkModel(serverDB, userId, workspaceId);
        const work = await owner.registerCanvas(params({ visibility }));
        await serverDB
          .update(agents)
          .set({ visibility: visibility === 'public' ? 'private' : 'public' })
          .where(eq(agents.id, agentId));

        await owner.registerCanvas(
          params({ toolCallId: 'call-canvas-update', toolName: 'updateCanvas' }),
        );

        const teammate = new WorkModel(serverDB, userId2, workspaceId);
        expect((await teammate.findCanvas('cvs_cost'))?.work.id).toBe(
          visibility === 'public' ? work.id : undefined,
        );
        expect((await owner.findCanvas('cvs_cost'))?.work.visibility).toBe(visibility);
      },
    );

    it('keeps an explicitly private canvas private under a public agent', async () => {
      const owner = new WorkModel(serverDB, userId, workspaceId);
      await owner.registerCanvas(params({ visibility: 'private' }));

      expect(await new WorkModel(serverDB, userId2, workspaceId).findCanvas('cvs_cost')).toBeNull();
    });

    it('does not inherit public visibility from an agent outside the workspace', async () => {
      const owner = new WorkModel(serverDB, userId, workspaceId);
      await owner.registerCanvas(params({ agentId: agentId2 }));

      expect(await new WorkModel(serverDB, userId2, workspaceId).findCanvas('cvs_cost')).toBeNull();
    });
  });

  it('appends a version per registration of the same canvas id', async () => {
    const model = new WorkModel(serverDB, userId);

    const first = await model.registerCanvas(params());
    const second = await model.registerCanvas(
      params({
        metadata: { ...params().metadata, manifestKey: 'canvas/u/cvs_cost/manifests/b.json' },
        title: 'October cost report v2',
        toolCallId: 'call-canvas-2',
        toolName: 'writeCanvasFiles',
      }),
    );

    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({
      resourceType: 'canvas',
      title: 'October cost report v2',
      type: 'canvas',
    });

    const versions = await model.listVersions(first.id);
    expect(versions.map((v) => [v.version, v.changeType])).toEqual([
      [2, 'updated'],
      [1, 'created'],
    ]);
    expect(versions[0].metadata?.canvas?.manifestKey).toBe('canvas/u/cvs_cost/manifests/b.json');
    expect(versions[1]).toMatchObject({ messageId: null, toolCallId: 'call-canvas-1' });
  });

  it('resolves a canvas with its current version, scoped to the owner', async () => {
    const model = new WorkModel(serverDB, userId);
    const work = await model.registerCanvas(params());

    const found = await model.findCanvas('cvs_cost');
    expect(found).toMatchObject({ version: { version: 1 }, work: { id: work.id } });
    expect(found?.version.metadata?.canvas?.entry).toBe('index.html');

    expect(await new WorkModel(serverDB, userId2).findCanvas('cvs_cost')).toBeNull();
    expect(await model.findCanvas('cvs_missing')).toBeNull();
  });

  it('rejects a stale snapshot without changing the current canvas or its history', async () => {
    const model = new WorkModel(serverDB, userId);
    const first = await model.registerCanvas(params({ expectedVersion: 0 }));

    await expect(
      model.registerCanvas(params({ expectedVersion: 0, toolCallId: 'stale', title: 'Stale' })),
    ).rejects.toThrow('Canvas version conflict');
    expect((await model.findCanvas('cvs_cost'))?.work.title).toBe(params().title);
    expect(await model.listVersions(first.id)).toHaveLength(1);
  });

  it('recovers an operation version even after a later version became current', async () => {
    const model = new WorkModel(serverDB, userId);
    await model.registerCanvas(params({ expectedVersion: 0 }));
    await model.registerCanvas(params({ expectedVersion: 1, toolCallId: 'second' }));

    const saved = await model.findCanvasVersionByToolCall('cvs_cost', 'call-canvas-1');
    expect(saved?.version).toBe(1);
    expect(
      await new WorkModel(serverDB, userId2).findCanvasVersionByToolCall(
        'cvs_cost',
        'call-canvas-1',
      ),
    ).toBeNull();
    await model.registerCanvas(params({ expectedVersion: 0 }));
    expect((await model.findCanvas('cvs_cost'))?.version.version).toBe(2);
  });

  it('reads a specific version of a canvas', async () => {
    const model = new WorkModel(serverDB, userId);
    const work = await model.registerCanvas(params());
    await model.registerCanvas(params({ toolCallId: 'call-canvas-2' }));

    expect((await model.findCanvasVersion(work.id, 1))?.version).toBe(1);
    expect((await model.findCanvasVersion(work.id, 2))?.version).toBe(2);
    expect(await model.findCanvasVersion(work.id, 3)).toBeNull();
  });

  it('lists canvases first made by an agent, newest first', async () => {
    const model = new WorkModel(serverDB, userId);
    await model.registerCanvas(params());
    await model.registerCanvas(params({ canvasId: 'cvs_other', title: 'Other', toolCallId: 'c3' }));

    const list = await model.listCanvases({ agentId });
    expect(list.map((item) => item.resourceId)).toEqual(['cvs_other', 'cvs_cost']);
    expect(await model.listCanvases({ agentId: 'nobody' })).toEqual([]);
  });

  it('reports a deleted canvas work so its stored files can be purged', async () => {
    const model = new WorkModel(serverDB, userId);
    const work = await model.registerCanvas(params());
    const secondManifest = 'canvas/u/cvs_cost/manifests/b.json';
    await model.registerCanvas(
      params({
        metadata: { ...params().metadata, manifestKey: secondManifest },
        toolCallId: 'call-canvas-delete-2',
      }),
    );

    const [removed] = await model.deleteWork({ id: work.id });
    expect(removed).toMatchObject({ resourceId: 'cvs_cost', resourceType: 'canvas' });
    expect(removed.canvasManifestKeys).toEqual(
      expect.arrayContaining([params().metadata.manifestKey, secondManifest]),
    );
    expect(removed.canvasManifestKeys).toHaveLength(2);
    expect(await model.findCanvas('cvs_cost')).toBeNull();
    expect(await model.listVersions(work.id)).toEqual([]);
  });

  it('records where a canvas is published, owner only, keeping other metadata', async () => {
    const model = new WorkModel(serverDB, userId);
    await model.registerCanvas(params());

    expect(
      await new WorkModel(serverDB, userId2).recordCanvasPublish('cvs_cost', {
        deploymentId: 'dep_1',
        publishedVersion: 1,
        url: 'https://evil.lobehub.sites',
      }),
    ).toBeNull();
    const work = await model.recordCanvasPublish('cvs_cost', {
      deploymentId: 'dep_1',
      publishedVersion: 1,
      url: 'https://cost.lobehub.sites',
    });

    expect(work).toMatchObject({
      metadata: { canvasPublish: { deploymentId: 'dep_1', publishedVersion: 1 } },
      url: 'https://cost.lobehub.sites',
    });
    expect((await model.findCanvas('cvs_cost'))?.work.url).toBe('https://cost.lobehub.sites');
  });

  it('maps published deployment ids back to the canvases the caller can see', async () => {
    const model = new WorkModel(serverDB, userId);
    await model.registerCanvas(params());
    await model.registerCanvas(params({ canvasId: 'cvs_draft', toolCallId: 'call-canvas-2' }));
    await model.recordCanvasPublish('cvs_cost', {
      deploymentId: 'dep_1',
      publishedVersion: 1,
      url: 'https://cost.lobehub.sites',
    });

    expect(await model.findCanvasIdsByDeploymentIds(['dep_1', 'dep_unknown'])).toEqual({
      dep_1: 'cvs_cost',
    });
    expect(await model.findCanvasIdsByDeploymentIds([])).toEqual({});
    expect(await new WorkModel(serverDB, userId2).findCanvasIdsByDeploymentIds(['dep_1'])).toEqual(
      {},
    );
  });

  it('keeps the public link of a published canvas when a newer version is registered', async () => {
    const model = new WorkModel(serverDB, userId);
    await model.registerCanvas(params());
    await model.recordCanvasPublish('cvs_cost', {
      deploymentId: 'dep_1',
      publishedVersion: 1,
      url: 'https://cost.lobehub.sites',
    });

    await model.registerCanvas(params({ toolCallId: 'call-canvas-2', toolName: 'updateCanvas' }));

    const current = await model.findCanvas('cvs_cost');
    expect(current?.version.version).toBe(2);
    expect(current?.work).toMatchObject({
      metadata: { canvasPublish: { deploymentId: 'dep_1', publishedVersion: 1 } },
      url: 'https://cost.lobehub.sites',
    });
  });

  it('resolves the canvas id behind a work id, owner only', async () => {
    const model = new WorkModel(serverDB, userId);
    const work = await model.registerCanvas(params());

    expect(await model.findCanvasIdByWorkId(work.id)).toBe('cvs_cost');
    expect(await new WorkModel(serverDB, userId2).findCanvasIdByWorkId(work.id)).toBeNull();
    expect(await model.findCanvasIdByWorkId('wrk_missing')).toBeNull();
  });

  it('ignores a work of another type when resolving a canvas id', async () => {
    const model = new WorkModel(serverDB, userId);
    await serverDB.insert(works).values({
      id: 'wrk_task_shaped',
      resourceId: 'tsk_shaped',
      resourceType: 'task',
      toolIdentifier: 'lobe-task',
      toolName: 'createTask',
      type: 'task',
      userId,
      visibility: 'private',
    });

    expect(await model.findCanvasIdByWorkId('wrk_task_shaped')).toBeNull();
  });

  it('skips canvas works that captured no resource id when mapping deployments', async () => {
    const model = new WorkModel(serverDB, userId);
    await serverDB.insert(works).values({
      id: 'wrk_canvas_orphan',
      metadata: { canvasPublish: { deploymentId: 'dep_orphan', publishedVersion: 1 } },
      resourceId: null,
      resourceType: 'canvas',
      toolIdentifier: 'lobe-canvas',
      toolName: 'createCanvas',
      type: 'canvas',
      userId,
      visibility: 'private',
    });

    expect(await model.findCanvasIdsByDeploymentIds(['dep_orphan'])).toEqual({});
  });

  it('only surfaces canvas works to clients that opted into newer work types', async () => {
    const model = new WorkModel(serverDB, userId);
    await model.registerCanvas(params());

    const optedIn = await model.listSummariesByRootOperations({
      includeFileWorks: true,
      rootOperationIds: ['op-canvas-1'],
    });
    expect(optedIn['op-canvas-1']).toHaveLength(1);
    expect(optedIn['op-canvas-1'][0]).toMatchObject({ type: 'canvas' });

    const legacy = await model.listSummariesByRootOperations({ rootOperationIds: ['op-canvas-1'] });
    expect(legacy['op-canvas-1'] ?? []).toEqual([]);
  });

  describe('version lookups for artboard sources', () => {
    it('finds the version row of a canvas and maps version rows back to their canvas', async () => {
      const owner = new WorkModel(serverDB, userId);
      const work = await owner.registerCanvas(params());
      await owner.registerCanvas(params({ toolCallId: 'call-canvas-2', toolName: 'updateCanvas' }));

      const first = await owner.findCanvasVersionId('cvs_cost', 1);
      const second = await owner.findCanvasVersionId('cvs_cost', 2);
      expect(first).toBeTruthy();
      expect(second).toBeTruthy();
      expect(await owner.findCanvasVersionId('cvs_cost', 3)).toBeNull();

      expect(await owner.findCanvasSourcesByVersionIds([first!, second!])).toEqual({
        [first!]: { canvasId: 'cvs_cost', version: 1 },
        [second!]: { canvasId: 'cvs_cost', version: 2 },
      });

      // A version whose canvas Work lost its resourceId is not mapped.
      await serverDB.update(works).set({ resourceId: null }).where(eq(works.id, work.id));
      expect(await owner.findCanvasSourcesByVersionIds([first!, second!])).toEqual({});
    });

    it('resolves an empty id list without querying', async () => {
      const owner = new WorkModel(serverDB, userId);

      expect(await owner.findCanvasSourcesByVersionIds([])).toEqual({});
    });

    it('hides a canvas in the trash and a canvas of another user', async () => {
      const owner = new WorkModel(serverDB, userId);
      const work = await owner.registerCanvas(params());
      const versionId = (await owner.findCanvasVersionId('cvs_cost', 1))!;

      expect(
        await new WorkModel(serverDB, userId2).findCanvasSourcesByVersionIds([versionId]),
      ).toEqual({});

      await serverDB
        .update(works)
        .set({ deletedAt: new Date(), isDeleted: true })
        .where(eq(works.id, work.id));
      expect(await owner.findCanvasSourcesByVersionIds([versionId])).toEqual({});
    });
  });
});
