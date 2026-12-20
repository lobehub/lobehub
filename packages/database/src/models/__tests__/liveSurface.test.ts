// @vitest-environment node
import type { LiveSurface, LiveSurfaceRun, LiveSurfaceSandboxSpec } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { liveSurfaces, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { LiveSurfaceModel } from '../liveSurface';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'live-surface-user';
const otherUserId = 'live-surface-other';
const workspaceId = 'live-surface-ws';

const model = new LiveSurfaceModel(serverDB, userId);

const sandbox: LiveSurfaceSandboxSpec = {
  allowedNetworkDomains: [],
  command: ['python3', 'fetch.py'],
  credentialKeys: [],
  entryFile: 'fetch.py',
  files: { 'fetch.py': 'print("1")' },
  runtime: 'cloud_sandbox',
  scriptHash: 'script-hash-1',
  timeoutMs: 30_000,
};

const makeSurface = (patch: Partial<LiveSurface> = {}): LiveSurface => ({
  createdAt: '2026-12-18T00:00:00.000Z',
  fallback: 'fallback',
  id: 'surface-1',
  latestOkRunId: null,
  latestRunId: null,
  operations: [],
  outputSchema: { type: 'object' },
  sandbox,
  title: 'Live surface',
  updatedAt: '2026-12-18T00:00:00.000Z',
  ...patch,
});

const makeRun = (patch: Partial<LiveSurfaceRun> = {}): LiveSurfaceRun => ({
  createdAt: '2026-12-18T00:00:00.000Z',
  id: 'run-1',
  prevRunId: null,
  scriptHash: 'script-hash-1',
  status: 'ok',
  surfaceId: 'surface-1',
  trigger: 'initial',
  unchanged: false,
  ...patch,
});

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'WS', primaryOwnerId: userId, slug: workspaceId });
});

describe('LiveSurfaceModel', () => {
  it('creates a surface with its initial run and reads both back', async () => {
    const surface = makeSurface();
    const run = makeRun();

    const snapshot = await model.create(surface, run);

    expect(snapshot).toEqual({
      latestOkDataModel: null,
      latestOkRun: run,
      latestRun: run,
      runs: [run],
      surface,
    });
    expect(await model.findById(surface.id)).toEqual(surface);
    expect(await model.list()).toEqual([surface]);
    expect(await model.listRuns(surface.id)).toEqual([run]);
    expect(await model.findRunById(surface.id, run.id)).toEqual(run);
  });

  it('round-trips the optional fields of a surface and its run', async () => {
    const surface = makeSurface({ id: 'surface-2', workId: 'work-1' });
    const run = makeRun({
      createdAt: '2026-12-18T01:00:00.000Z',
      dataHash: 'data-hash',
      dataModel: { value: 1 },
      dataSourceRunId: 'run-0',
      durationMs: 12,
      error: { code: 'SCHEMA_INVALID', message: 'bad output' },
      fallback: 'previous',
      finishedAt: '2026-12-18T01:00:01.000Z',
      id: 'run-2',
      logs: { stderr: '', stdout: 'ok' },
      prevRunId: 'run-1',
      status: 'error',
      surfaceId: 'surface-2',
      trigger: 'manual',
      unchanged: true,
    });

    await model.create(surface, run);

    expect(await model.findById(surface.id)).toEqual(surface);
    expect(await model.findRunById(surface.id, run.id)).toEqual(run);
  });

  it('deletes a surface and its runs only for its owner', async () => {
    const surface = makeSurface();
    await model.create(surface, makeRun());

    await new LiveSurfaceModel(serverDB, otherUserId).delete(surface.id);
    expect(await model.findById(surface.id)).toEqual(surface);

    await model.delete(surface.id);
    expect(await model.findById(surface.id)).toBeNull();
    expect(await model.listRuns(surface.id)).toEqual([]);
  });

  it('scopes surfaces to their owner and workspace', async () => {
    const workspaceModel = new LiveSurfaceModel(serverDB, userId, workspaceId);
    const surface = makeSurface({ id: 'surface-ws' });
    const run = makeRun({ surfaceId: 'surface-ws' });

    await workspaceModel.create(surface, run);

    expect(await workspaceModel.findById(surface.id)).toEqual(surface);
    expect(await model.findById(surface.id)).toBeNull();
    expect(await model.list()).toEqual([]);
    expect(
      await new LiveSurfaceModel(serverDB, userId, 'other-ws').findById(surface.id),
    ).toBeNull();

    await new LiveSurfaceModel(serverDB, otherUserId, workspaceId).delete(surface.id);
    expect(await workspaceModel.findById(surface.id)).toEqual(surface);

    await workspaceModel.delete(surface.id);
    expect(await workspaceModel.findById(surface.id)).toBeNull();
  });

  it('returns null when a surface does not exist', async () => {
    expect(await model.getSnapshot('missing')).toBeNull();
    expect(await model.findRunById('missing', 'run-1')).toBeNull();
  });

  it('builds a snapshot from the pointed runs', async () => {
    const surface = makeSurface();
    const run = makeRun({ dataModel: { count: 1 } });
    await model.create(surface, run);

    expect(await model.getSnapshot(surface.id)).toEqual({
      latestOkDataModel: null,
      latestOkRun: null,
      latestRun: null,
      runs: [run],
      surface,
    });

    await serverDB
      .update(liveSurfaces)
      .set({ latestOkRunId: run.id, latestRunId: run.id })
      .where(eq(liveSurfaces.id, surface.id));

    const pointed = await model.getSnapshot(surface.id);
    expect(pointed?.latestOkDataModel).toEqual({ count: 1 });
    expect(pointed?.latestRun).toEqual(run);
    expect(pointed?.latestOkRun).toEqual(run);
    expect(pointed?.runs).toEqual([run]);
    expect(pointed?.surface.latestRunId).toBe(run.id);
    expect(pointed?.surface.latestOkRunId).toBe(run.id);
  });

  it('still finds the pointed runs when the run list is limited', async () => {
    const surface = makeSurface();
    await model.create(surface, makeRun());
    const latest = makeRun({ createdAt: '2026-12-18T02:00:00.000Z', id: 'run-2' });
    await model.recordRun(surface.id, latest);

    const snapshot = await model.getSnapshot(surface.id, 1);
    expect(snapshot?.runs).toEqual([latest]);
    expect(snapshot?.latestRun?.id).toBe('run-2');
    expect(snapshot?.latestOkRun?.id).toBe('run-2');

    await serverDB
      .update(liveSurfaces)
      .set({ latestOkRunId: 'run-1', latestRunId: 'run-1' })
      .where(eq(liveSurfaces.id, surface.id));

    const older = await model.getSnapshot(surface.id, 1);
    expect(older?.runs.map((item) => item.id)).toEqual(['run-2']);
    expect(older?.latestRun?.id).toBe('run-1');
    expect(older?.latestOkRun?.id).toBe('run-1');
    expect(older?.latestOkDataModel).toBeNull();
  });

  it('records an ok run and advances the pointers, fallback and script', async () => {
    const surface = makeSurface();
    await model.create(surface, makeRun());

    const nextSandbox = { ...sandbox, scriptHash: 'script-hash-2' };
    const run = makeRun({
      createdAt: '2026-12-18T03:00:00.000Z',
      fallback: 'fresh fallback',
      finishedAt: '2026-12-18T03:00:05.000Z',
      id: 'run-2',
      trigger: 'repair',
    });
    await model.recordRun(surface.id, run, { nextSandbox, workId: 'work-2' });

    const found = await model.findById(surface.id);
    expect(found).toMatchObject({
      fallback: 'fresh fallback',
      latestOkRunId: 'run-2',
      latestRunId: 'run-2',
      sandbox: nextSandbox,
      workId: 'work-2',
    });
    expect(found?.updatedAt).toBe('2026-12-18T03:00:05.000Z');
  });

  it('keeps the last ok run and fallback when a run fails', async () => {
    const surface = makeSurface();
    await model.create(surface, makeRun());

    await model.recordRun(
      surface.id,
      makeRun({
        createdAt: '2026-12-18T04:00:00.000Z',
        error: { code: 'SANDBOX_TIMEOUT', message: 'timed out' },
        id: 'run-2',
        status: 'error',
        trigger: 'manual',
      }),
    );

    const found = await model.findById(surface.id);
    expect(found).toMatchObject({
      fallback: 'fallback',
      latestOkRunId: null,
      latestRunId: 'run-2',
    });
  });

  it('resolves run data through the source run it points to', async () => {
    const surface = makeSurface();
    const source = makeRun({ dataModel: { count: 2 }, id: 'run-source' });
    await model.create(surface, source);
    await model.recordRun(
      surface.id,
      makeRun({
        createdAt: '2026-12-18T05:00:00.000Z',
        dataSourceRunId: 'run-source',
        id: 'run-unchanged',
        trigger: 'manual',
        unchanged: true,
      }),
    );

    expect(await model.resolveRunData(surface.id, 'missing')).toEqual({
      dataModel: null,
      run: null,
      sourceRunId: null,
    });

    const direct = await model.resolveRunData(surface.id, 'run-source');
    expect(direct).toEqual({
      dataModel: { count: 2 },
      run: source,
      sourceRunId: 'run-source',
    });

    const viaSource = await model.resolveRunData(surface.id, 'run-unchanged');
    expect(viaSource.dataModel).toEqual({ count: 2 });
    expect(viaSource.run?.id).toBe('run-unchanged');
    expect(viaSource.sourceRunId).toBe('run-source');
  });

  it('resolves to nothing when the source run is gone or absent', async () => {
    const surface = makeSurface();
    await model.create(surface, makeRun());

    await model.recordRun(
      surface.id,
      makeRun({
        createdAt: '2026-12-18T06:00:00.000Z',
        dataSourceRunId: 'run-gone',
        id: 'run-orphan',
        trigger: 'manual',
      }),
    );
    await model.recordRun(
      surface.id,
      makeRun({ createdAt: '2026-12-18T07:00:00.000Z', id: 'run-empty', trigger: 'manual' }),
    );

    const orphan = await model.resolveRunData(surface.id, 'run-orphan');
    expect(orphan.dataModel).toBeNull();
    expect(orphan.sourceRunId).toBeNull();
    expect(orphan.run?.id).toBe('run-orphan');

    const empty = await model.resolveRunData(surface.id, 'run-empty');
    expect(empty.dataModel).toBeNull();
    expect(empty.sourceRunId).toBeNull();
    expect(empty.run?.id).toBe('run-empty');
  });

  it('sets the work id only on its own surface', async () => {
    const surface = makeSurface();
    await model.create(surface, makeRun());

    await model.setWorkId(surface.id, 'work-9');
    expect((await model.findById(surface.id))?.workId).toBe('work-9');

    await new LiveSurfaceModel(serverDB, otherUserId).setWorkId(surface.id, 'work-hijack');
    expect((await model.findById(surface.id))?.workId).toBe('work-9');
  });
});
