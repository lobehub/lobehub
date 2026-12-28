// @vitest-environment node
import type { LiveSurface, LiveSurfaceRun, LiveSurfaceSandboxSpec } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { liveSurfaceRuns, liveSurfaces, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { LiveSurfaceModel } from '../liveSurface';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'live-surface-user';
const otherUserId = 'live-surface-other-user';
const workspaceId = 'live-surface-workspace';

const sandbox: LiveSurfaceSandboxSpec = {
  allowedNetworkDomains: ['api.example.com'],
  command: ['python3', 'fetch.py'],
  credentialKeys: ['EXAMPLE_TOKEN'],
  entryFile: 'fetch.py',
  files: { 'fetch.py': 'print("{}")' },
  runtime: 'cloud_sandbox',
  scriptHash: 'script-hash-v1',
  timeoutMs: 30_000,
};

const buildSurface = (id: string, overrides: Partial<LiveSurface> = {}): LiveSurface => ({
  createdAt: '2026-12-01T00:00:00.000Z',
  fallback: 'Revenue: 10',
  id,
  latestOkRunId: `${id}-run-1`,
  latestRunId: `${id}-run-1`,
  operations: [{ createSurface: { catalogId: 'basic', surfaceId: id } } as never],
  outputSchema: { properties: { revenue: { type: 'number' } }, type: 'object' },
  sandbox,
  title: 'Revenue report',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

const buildRun = (
  surfaceId: string,
  id: string,
  overrides: Partial<LiveSurfaceRun> = {},
): LiveSurfaceRun => ({
  createdAt: '2026-12-01T00:00:00.000Z',
  id,
  scriptHash: 'script-hash-v1',
  status: 'ok',
  surfaceId,
  trigger: 'initial',
  ...overrides,
});

/** Creates a surface whose initial run is a minimal `ok` run (all optional fields omitted). */
const createMinimal = async (model: LiveSurfaceModel, id: string) => {
  const surface = buildSurface(id);
  const run = buildRun(id, `${id}-run-1`);
  await model.create(surface, run);
  return { run, surface };
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Live surface workspace',
    primaryOwnerId: userId,
    slug: 'live-surface-ws',
  });
});

afterEach(async () => {
  // live_surfaces / live_surface_runs / workspaces cascade from users.
  await serverDB.delete(users);
});

describe('LiveSurfaceModel', () => {
  describe('create', () => {
    it('persists the surface and its full initial run, and returns the initial snapshot', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      const surface = buildSurface('ls-full', {
        presentation: 'card' as never,
        workId: 'work-ls-full',
      });
      const initialRun = buildRun('ls-full', 'ls-full-run-1', {
        dataHash: 'hash-1',
        dataModel: { revenue: 10 },
        durationMs: 0,
        error: { code: 'SCHEMA_INVALID', message: 'kept for audit' },
        fallback: 'Revenue: 10',
        finishedAt: '2026-12-01T00:00:01.000Z',
        logs: { stderr: '', stdout: 'ok' },
        prevRunId: null,
        unchanged: true,
      });

      const snapshot = await model.create(surface, initialRun);

      expect(snapshot).toEqual({
        latestOkDataModel: { revenue: 10 },
        latestOkRun: initialRun,
        latestRun: initialRun,
        runs: [initialRun],
        surface,
      });

      const [surfaceRow] = await serverDB
        .select()
        .from(liveSurfaces)
        .where(eq(liveSurfaces.id, 'ls-full'));
      expect(surfaceRow).toMatchObject({
        presentation: 'card',
        userId,
        workId: 'work-ls-full',
        workspaceId: null,
      });

      const [runRow] = await serverDB
        .select()
        .from(liveSurfaceRuns)
        .where(eq(liveSurfaceRuns.id, 'ls-full-run-1'));
      expect(runRow).toMatchObject({
        dataHash: 'hash-1',
        dataModel: { revenue: 10 },
        durationMs: 0,
        error: { code: 'SCHEMA_INVALID', message: 'kept for audit' },
        fallback: 'Revenue: 10',
        logs: { stderr: '', stdout: 'ok' },
        prevRunId: null,
        surfaceId: 'ls-full',
        unchanged: true,
        userId,
      });
      expect(runRow.finishedAt?.toISOString()).toBe('2026-12-01T00:00:01.000Z');

      // Reading back through the model maps every populated column onto the domain shape.
      expect(await model.findById('ls-full')).toEqual(surface);
      expect(await model.findRunById('ls-full', 'ls-full-run-1')).toEqual(initialRun);
    });

    it('stores nulls for omitted optional fields and reads them back without those keys', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      const { run, surface } = await createMinimal(model, 'ls-min');

      const snapshot = await model.create(buildSurface('ls-min-2'), buildRun('ls-min-2', 'r-2'));
      expect(snapshot.latestOkDataModel).toBeNull();

      const [runRow] = await serverDB
        .select()
        .from(liveSurfaceRuns)
        .where(eq(liveSurfaceRuns.id, run.id));
      expect(runRow).toMatchObject({
        dataHash: null,
        dataModel: null,
        dataSourceRunId: null,
        durationMs: null,
        error: null,
        fallback: null,
        finishedAt: null,
        logs: null,
        prevRunId: null,
        unchanged: false,
      });

      const found = await model.findById(surface.id);
      expect(found).toEqual(surface);
      expect(found).not.toHaveProperty('presentation');
      expect(found).not.toHaveProperty('workId');

      const storedRun = await model.findRunById(surface.id, run.id);
      expect(storedRun).toEqual({ ...run, prevRunId: null, unchanged: false });
    });

    it('rolls back the surface when the initial run cannot be written', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await createMinimal(model, 'ls-dup-run');

      // Reusing the run id violates the run primary key inside the same transaction.
      await expect(
        model.create(buildSurface('ls-orphan'), buildRun('ls-orphan', 'ls-dup-run-run-1')),
      ).rejects.toThrow();

      expect(await model.findById('ls-orphan')).toBeNull();
    });
  });

  describe('ownership scoping', () => {
    it('keeps personal and workspace surfaces apart and hides other users', async () => {
      const personal = new LiveSurfaceModel(serverDB, userId);
      const workspace = new LiveSurfaceModel(serverDB, userId, workspaceId);
      const other = new LiveSurfaceModel(serverDB, otherUserId);

      await createMinimal(personal, 'ls-personal');
      await createMinimal(workspace, 'ls-workspace');

      const [workspaceRow] = await serverDB
        .select({ workspaceId: liveSurfaces.workspaceId })
        .from(liveSurfaces)
        .where(eq(liveSurfaces.id, 'ls-workspace'));
      expect(workspaceRow.workspaceId).toBe(workspaceId);

      expect((await personal.list()).map((s) => s.id)).toEqual(['ls-personal']);
      expect((await workspace.list()).map((s) => s.id)).toEqual(['ls-workspace']);
      expect(await other.list()).toEqual([]);

      expect(await personal.findById('ls-workspace')).toBeNull();
      expect(await workspace.findById('ls-personal')).toBeNull();
      expect(await other.findById('ls-personal')).toBeNull();
      expect(await other.findRunById('ls-personal', 'ls-personal-run-1')).toBeNull();
      expect(await other.listRuns('ls-personal')).toEqual([]);
    });

    it('orders list() by most recently updated first', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await model.create(
        buildSurface('ls-old', { updatedAt: '2026-12-01T00:00:00.000Z' }),
        buildRun('ls-old', 'ls-old-run-1'),
      );
      await model.create(
        buildSurface('ls-new', { updatedAt: '2026-12-05T00:00:00.000Z' }),
        buildRun('ls-new', 'ls-new-run-1'),
      );

      expect((await model.list()).map((s) => s.id)).toEqual(['ls-new', 'ls-old']);
    });
  });

  describe('delete', () => {
    it('deletes an owned surface with its runs and ignores surfaces outside the scope', async () => {
      const personal = new LiveSurfaceModel(serverDB, userId);
      const workspace = new LiveSurfaceModel(serverDB, userId, workspaceId);
      await createMinimal(personal, 'ls-del');
      await createMinimal(workspace, 'ls-keep');

      // Wrong scope: the workspace model cannot delete a personal surface.
      await workspace.delete('ls-del');
      expect(await personal.findById('ls-del')).not.toBeNull();

      await personal.delete('ls-del');
      expect(await personal.findById('ls-del')).toBeNull();
      const runs = await serverDB
        .select()
        .from(liveSurfaceRuns)
        .where(eq(liveSurfaceRuns.surfaceId, 'ls-del'));
      expect(runs).toEqual([]);
      expect(await workspace.findById('ls-keep')).not.toBeNull();
    });
  });

  describe('listRuns', () => {
    it('returns runs newest first, breaking createdAt ties by id, and honours the limit', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await createMinimal(model, 'ls-runs');
      await model.recordRun(
        'ls-runs',
        buildRun('ls-runs', 'ls-runs-run-a', {
          createdAt: '2026-12-02T00:00:00.000Z',
          trigger: 'manual',
        }),
      );
      await model.recordRun(
        'ls-runs',
        buildRun('ls-runs', 'ls-runs-run-b', {
          createdAt: '2026-12-02T00:00:00.000Z',
          trigger: 'manual',
        }),
      );

      expect((await model.listRuns('ls-runs')).map((r) => r.id)).toEqual([
        'ls-runs-run-b',
        'ls-runs-run-a',
        'ls-runs-run-1',
      ]);
      expect((await model.listRuns('ls-runs', 1)).map((r) => r.id)).toEqual(['ls-runs-run-b']);
    });
  });

  describe('recordRun', () => {
    it('advances both pointers and the fallback on an ok run, and applies sandbox / workId', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await createMinimal(model, 'ls-ok');

      const nextSandbox = { ...sandbox, scriptHash: 'script-hash-v2' };
      await model.recordRun(
        'ls-ok',
        buildRun('ls-ok', 'ls-ok-run-2', {
          createdAt: '2026-12-03T00:00:00.000Z',
          dataModel: { revenue: 20 },
          fallback: 'Revenue: 20',
          finishedAt: '2026-12-03T00:00:05.000Z',
          prevRunId: 'ls-ok-run-1',
          scriptHash: 'script-hash-v2',
          trigger: 'repair',
        }),
        { nextSandbox, workId: 'work-ls-ok' },
      );

      const surface = await model.findById('ls-ok');
      expect(surface).toMatchObject({
        fallback: 'Revenue: 20',
        latestOkRunId: 'ls-ok-run-2',
        latestRunId: 'ls-ok-run-2',
        sandbox: nextSandbox,
        updatedAt: '2026-12-03T00:00:05.000Z',
        workId: 'work-ls-ok',
      });
    });

    it('keeps the previous fallback when an ok run reports none, stamping updatedAt from createdAt', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await createMinimal(model, 'ls-nofb');

      await model.recordRun(
        'ls-nofb',
        buildRun('ls-nofb', 'ls-nofb-run-2', {
          createdAt: '2026-12-04T00:00:00.000Z',
          trigger: 'manual',
        }),
      );

      const surface = await model.findById('ls-nofb');
      expect(surface).toMatchObject({
        fallback: 'Revenue: 10',
        latestOkRunId: 'ls-nofb-run-2',
        latestRunId: 'ls-nofb-run-2',
        sandbox,
        updatedAt: '2026-12-04T00:00:00.000Z',
      });
      expect(surface).not.toHaveProperty('workId');
    });

    it('moves only latestRunId on an error run so the last good snapshot keeps rendering', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await createMinimal(model, 'ls-err');

      await model.recordRun(
        'ls-err',
        buildRun('ls-err', 'ls-err-run-2', {
          createdAt: '2026-12-05T00:00:00.000Z',
          error: { code: 'SANDBOX_TIMEOUT', message: 'timed out' },
          fallback: 'should not be applied',
          status: 'error',
          trigger: 'manual',
        }),
      );

      const surface = await model.findById('ls-err');
      expect(surface).toMatchObject({
        fallback: 'Revenue: 10',
        latestOkRunId: 'ls-err-run-1',
        latestRunId: 'ls-err-run-2',
      });
      const errorRun = await model.findRunById('ls-err', 'ls-err-run-2');
      expect(errorRun).toMatchObject({
        error: { code: 'SANDBOX_TIMEOUT', message: 'timed out' },
        status: 'error',
      });
    });

    it("does not move another user's surface pointers", async () => {
      const owner = new LiveSurfaceModel(serverDB, userId);
      const other = new LiveSurfaceModel(serverDB, otherUserId);
      await createMinimal(owner, 'ls-foreign');

      await other.recordRun(
        'ls-foreign',
        buildRun('ls-foreign', 'ls-foreign-run-x', { trigger: 'manual' }),
      );

      expect(await owner.findById('ls-foreign')).toMatchObject({
        latestOkRunId: 'ls-foreign-run-1',
        latestRunId: 'ls-foreign-run-1',
      });
      // The foreign run row belongs to the other user, so the owner never sees it.
      expect(await owner.findRunById('ls-foreign', 'ls-foreign-run-x')).toBeNull();
    });
  });

  describe('resolveRunData', () => {
    it('returns empty results for an unknown run', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await createMinimal(model, 'ls-resolve-missing');

      expect(await model.resolveRunData('ls-resolve-missing', 'nope')).toEqual({
        dataModel: null,
        run: null,
        sourceRunId: null,
      });
    });

    it('returns the inline data model when the run carries one', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      const surface = buildSurface('ls-inline');
      const run = buildRun('ls-inline', 'ls-inline-run-1', { dataModel: { revenue: 10 } });
      await model.create(surface, run);

      const result = await model.resolveRunData('ls-inline', run.id);
      expect(result.dataModel).toEqual({ revenue: 10 });
      expect(result.sourceRunId).toBe(run.id);
      expect(result.run?.id).toBe(run.id);
    });

    it('follows dataSourceRunId for unchanged runs and reports a dangling source as null', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await model.create(
        buildSurface('ls-src'),
        buildRun('ls-src', 'ls-src-run-1', { dataHash: 'h1', dataModel: { revenue: 10 } }),
      );
      await model.recordRun(
        'ls-src',
        buildRun('ls-src', 'ls-src-run-2', {
          createdAt: '2026-12-02T00:00:00.000Z',
          dataHash: 'h1',
          dataSourceRunId: 'ls-src-run-1',
          trigger: 'manual',
          unchanged: true,
        }),
      );
      await model.recordRun(
        'ls-src',
        buildRun('ls-src', 'ls-src-run-3', {
          createdAt: '2026-12-03T00:00:00.000Z',
          dataSourceRunId: 'ls-src-run-missing',
          trigger: 'manual',
          unchanged: true,
        }),
      );

      const followed = await model.resolveRunData('ls-src', 'ls-src-run-2');
      expect(followed).toMatchObject({
        dataModel: { revenue: 10 },
        run: { dataSourceRunId: 'ls-src-run-1', id: 'ls-src-run-2', unchanged: true },
        sourceRunId: 'ls-src-run-1',
      });

      const dangling = await model.resolveRunData('ls-src', 'ls-src-run-3');
      expect(dangling.dataModel).toBeNull();
      expect(dangling.sourceRunId).toBeNull();
      expect(dangling.run?.id).toBe('ls-src-run-3');
    });

    it('returns no data for a run without a data model or a source pointer', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      const { run } = await createMinimal(model, 'ls-nodata');

      const result = await model.resolveRunData('ls-nodata', run.id);
      expect(result).toEqual({
        dataModel: null,
        run: expect.objectContaining({ id: run.id }),
        sourceRunId: null,
      });
    });
  });

  describe('getSnapshot', () => {
    it('returns null for a surface outside the scope', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      expect(await model.getSnapshot('ls-none')).toBeNull();
    });

    it('resolves both pointers from the listed runs and the latest ok data model', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await model.create(
        buildSurface('ls-snap'),
        buildRun('ls-snap', 'ls-snap-run-1', { dataModel: { revenue: 10 } }),
      );
      await model.recordRun(
        'ls-snap',
        buildRun('ls-snap', 'ls-snap-run-2', {
          createdAt: '2026-12-02T00:00:00.000Z',
          error: { code: 'SANDBOX_EXIT', message: 'exit 1' },
          status: 'error',
          trigger: 'manual',
        }),
      );

      const snapshot = await model.getSnapshot('ls-snap');
      expect(snapshot?.runs.map((r) => r.id)).toEqual(['ls-snap-run-2', 'ls-snap-run-1']);
      expect(snapshot?.latestRun?.id).toBe('ls-snap-run-2');
      expect(snapshot?.latestOkRun?.id).toBe('ls-snap-run-1');
      expect(snapshot?.latestOkDataModel).toEqual({ revenue: 10 });
    });

    it('falls back to direct lookups when the pointed runs are beyond the run limit', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await model.create(
        buildSurface('ls-limit'),
        buildRun('ls-limit', 'ls-limit-run-1', { dataModel: { revenue: 10 } }),
      );
      await model.recordRun(
        'ls-limit',
        buildRun('ls-limit', 'ls-limit-run-2', {
          createdAt: '2026-12-02T00:00:00.000Z',
          dataModel: { revenue: 20 },
          trigger: 'manual',
        }),
      );
      // A newer run that is not referenced by any pointer pushes the pointed run out of the window.
      await serverDB.insert(liveSurfaceRuns).values({
        createdAt: new Date('2026-12-09T00:00:00.000Z'),
        id: 'ls-limit-run-orphan',
        scriptHash: 'script-hash-v1',
        status: 'running',
        surfaceId: 'ls-limit',
        trigger: 'manual',
        userId,
      });

      const snapshot = await model.getSnapshot('ls-limit', 1);
      expect(snapshot?.runs.map((r) => r.id)).toEqual(['ls-limit-run-orphan']);
      expect(snapshot?.latestRun?.id).toBe('ls-limit-run-2');
      expect(snapshot?.latestOkRun?.id).toBe('ls-limit-run-2');
      expect(snapshot?.latestOkDataModel).toEqual({ revenue: 20 });
    });

    it('returns null pointers and data when the surface has no runs recorded', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await createMinimal(model, 'ls-empty');
      await serverDB
        .update(liveSurfaces)
        .set({ latestOkRunId: null, latestRunId: null })
        .where(eq(liveSurfaces.id, 'ls-empty'));

      const snapshot = await model.getSnapshot('ls-empty');
      expect(snapshot).toMatchObject({
        latestOkDataModel: null,
        latestOkRun: null,
        latestRun: null,
      });
      expect(snapshot?.runs).toHaveLength(1);
    });

    it('yields null runs when a pointer references a run that no longer exists', async () => {
      const model = new LiveSurfaceModel(serverDB, userId);
      await createMinimal(model, 'ls-dangling');
      await serverDB
        .update(liveSurfaces)
        .set({ latestOkRunId: 'ls-gone-ok', latestRunId: 'ls-gone' })
        .where(eq(liveSurfaces.id, 'ls-dangling'));

      const snapshot = await model.getSnapshot('ls-dangling');
      expect(snapshot?.latestRun).toBeNull();
      expect(snapshot?.latestOkRun).toBeNull();
      expect(snapshot?.latestOkDataModel).toBeNull();
    });
  });

  describe('setWorkId', () => {
    it('links a Work to an owned surface only', async () => {
      const owner = new LiveSurfaceModel(serverDB, userId);
      const other = new LiveSurfaceModel(serverDB, otherUserId);
      await createMinimal(owner, 'ls-work');

      await other.setWorkId('ls-work', 'work-hijack');
      expect(await owner.findById('ls-work')).not.toHaveProperty('workId');

      await owner.setWorkId('ls-work', 'work-ls-work');
      expect((await owner.findById('ls-work'))?.workId).toBe('work-ls-work');
    });
  });
});
