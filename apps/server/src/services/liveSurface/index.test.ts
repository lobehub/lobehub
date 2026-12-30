import type { LiveSurface, LiveSurfaceRun, LiveSurfaceSandboxSpec } from '@lobechat/types';
import { A2UI_CATALOG_ID, A2UI_VERSION } from '@lobehub/a2ui/constants';
import { describe, expect, it, vi } from 'vitest';

import {
  LiveSurfaceService,
  type ServerLiveSurfaceSandboxExecutor,
  validateLiveSurfaceOutput,
} from './index';

const SURFACE_ID = 'ls_srv_test';

const OPERATIONS = [
  {
    createSurface: { catalogId: A2UI_CATALOG_ID, surfaceId: SURFACE_ID },
    version: A2UI_VERSION,
  },
  {
    updateComponents: {
      components: [
        { children: ['head', 'kpi'], component: 'Column', id: 'root' },
        { component: 'Heading', id: 'head', text: { '@path': '/title' } },
        { component: 'Stat', id: 'kpi', label: 'Open PRs', value: { '@path': '/countText' } },
      ],
      surfaceId: SURFACE_ID,
    },
    version: A2UI_VERSION,
  },
];

const OUTPUT_SCHEMA = {
  additionalProperties: false,
  properties: {
    count: { type: 'number' },
    countText: { type: 'string' },
    title: { type: 'string' },
  },
  required: ['title', 'count', 'countText'],
  type: 'object',
};

const SANDBOX_INPUT = {
  allowedNetworkDomains: ['api.github.com'],
  command: ['python3', 'fetch.py'],
  credentialKeys: ['GITHUB_TOKEN'],
  entryFile: 'fetch.py',
  files: { 'fetch.py': 'print("fetch")' },
  runtime: 'cloud_sandbox' as const,
};

const createInMemoryModel = () => {
  const surfaces = new Map<string, LiveSurface>();
  const runsBySurface = new Map<string, LiveSurfaceRun[]>();

  const model = {
    async create(surface: LiveSurface, initialRun: LiveSurfaceRun) {
      surfaces.set(surface.id, { ...surface });
      runsBySurface.set(surface.id, [{ ...initialRun }]);
      return {
        latestOkDataModel: initialRun.dataModel ?? null,
        latestOkRun: initialRun,
        latestRun: initialRun,
        runs: [initialRun],
        surface,
      };
    },
    async delete(surfaceId: string) {
      surfaces.delete(surfaceId);
      runsBySurface.delete(surfaceId);
    },
    async findById(surfaceId: string) {
      return surfaces.get(surfaceId) ?? null;
    },
    async findRunById(surfaceId: string, runId: string) {
      return (runsBySurface.get(surfaceId) ?? []).find((r) => r.id === runId) ?? null;
    },
    async getSnapshot(surfaceId: string) {
      const surface = surfaces.get(surfaceId);
      if (!surface) return null;
      const runs = [...(runsBySurface.get(surfaceId) ?? [])].reverse();
      const latestRun = surface.latestRunId
        ? (runs.find((r) => r.id === surface.latestRunId) ?? null)
        : null;
      const latestOkRun = surface.latestOkRunId
        ? (runs.find((r) => r.id === surface.latestOkRunId) ?? null)
        : null;
      const latestOkDataModel = latestOkRun
        ? (await model.resolveRunData(surfaceId, latestOkRun.id)).dataModel
        : null;
      return { latestOkDataModel, latestOkRun, latestRun, runs, surface };
    },
    async list() {
      return [...surfaces.values()];
    },
    async listRuns(surfaceId: string) {
      return [...(runsBySurface.get(surfaceId) ?? [])].reverse();
    },
    async recordRun(
      surfaceId: string,
      run: LiveSurfaceRun,
      options?: { nextSandbox?: LiveSurfaceSandboxSpec },
    ) {
      const surface = surfaces.get(surfaceId)!;
      const runs = runsBySurface.get(surfaceId) ?? [];
      runs.push({ ...run });
      runsBySurface.set(surfaceId, runs);
      surfaces.set(surfaceId, {
        ...surface,
        ...(run.status === 'ok'
          ? { fallback: run.fallback ?? surface.fallback, latestOkRunId: run.id }
          : {}),
        latestRunId: run.id,
        ...(options?.nextSandbox ? { sandbox: options.nextSandbox } : {}),
        updatedAt: run.finishedAt ?? run.createdAt,
      });
    },
    async resolveRunData(surfaceId: string, runId: string) {
      const run = await model.findRunById(surfaceId, runId);
      if (!run) return { dataModel: null, run: null, sourceRunId: null };
      if (run.dataModel) return { dataModel: run.dataModel, run, sourceRunId: run.id };
      if (run.dataSourceRunId) {
        const src = await model.findRunById(surfaceId, run.dataSourceRunId);
        return {
          dataModel: src?.dataModel ?? null,
          run,
          sourceRunId: src?.id ?? null,
        };
      }
      return { dataModel: null, run, sourceRunId: null };
    },
    async setWorkId(surfaceId: string, workId: string) {
      const surface = surfaces.get(surfaceId);
      if (surface) surfaces.set(surfaceId, { ...surface, workId });
    },
  };
  return model;
};

describe('LiveSurfaceService', () => {
  it('registers a live_report Work on create, deduplicates unchanged runs, preserves latestOkRun on error, and repairs script immutably', async () => {
    const model = createInMemoryModel();
    const registerLiveReport = vi.fn(async () => ({ id: 'wk_live_1' }));
    let step = 0;

    const executeSandbox: ServerLiveSurfaceSandboxExecutor = async () => {
      step += 1;
      if (step === 1 || step === 2) {
        return {
          durationMs: 20,
          logs: { stderr: '', stdout: '' },
          ok: true,
          rawOutput: JSON.stringify({ count: 7, countText: '7', title: 'PRs' }),
        };
      }
      if (step === 3) {
        return {
          durationMs: 15,
          error: { code: 'SANDBOX_EXIT', message: 'API 500' },
          logs: { stderr: 'API 500', stdout: '' },
          ok: false,
        };
      }
      return {
        durationMs: 12,
        logs: { stderr: '', stdout: '' },
        ok: true,
        rawOutput: JSON.stringify({ count: 9, countText: '9', title: 'PRs' }),
      };
    };

    const service = new LiveSurfaceService({} as any, 'user_1', undefined, {
      executeSandbox,
      model: model as any,
      workModel: { registerLiveReport } as any,
    });

    const created = await service.create({
      id: SURFACE_ID,
      operations: OPERATIONS,
      outputSchema: OUTPUT_SCHEMA,
      sandbox: SANDBOX_INPUT,
      title: 'PRs',
    });
    expect(created.success).toBe(true);
    if (!created.success) return;
    expect(created.surface.workId).toBe('wk_live_1');
    expect(registerLiveReport).toHaveBeenCalledTimes(1);

    // Unchanged refresh -> append-ref dedup, no redundant Work version
    const r2 = await service.refresh({ surfaceId: SURFACE_ID });
    expect(r2.run.unchanged).toBe(true);
    expect(r2.run.dataSourceRunId).toBe(created.run.id);
    expect(registerLiveReport).toHaveBeenCalledTimes(1);

    // Failed refresh -> preserves latestOkRunId
    const r3 = await service.refresh({ surfaceId: SURFACE_ID });
    expect(r3.run.status).toBe('error');
    expect(r3.snapshot.latestOkRun?.id).toBe(r2.run.id);
    expect(r3.snapshot.latestOkDataModel).toEqual({ count: 7, countText: '7', title: 'PRs' });

    // Script repair -> updates sandbox only, syncs Work summary
    const repaired = await service.repairScript({
      sandbox: { ...SANDBOX_INPUT, files: { 'fetch.py': 'print("fixed")' } },
      surfaceId: SURFACE_ID,
    });
    expect(repaired.success).toBe(true);
    if (!repaired.success) return;
    expect(repaired.snapshot.surface.operations).toEqual(OPERATIONS);
    expect(repaired.snapshot.surface.outputSchema).toEqual(OUTPUT_SCHEMA);
    expect(repaired.snapshot.latestOkDataModel).toEqual({ count: 9, countText: '9', title: 'PRs' });
    expect(registerLiveReport).toHaveBeenCalledTimes(2);
  });

  it('rejects output failing outputSchema in validateLiveSurfaceOutput', async () => {
    const res = await validateLiveSurfaceOutput({
      rawBytes: JSON.stringify({ count: 'not-a-number', countText: 'x', title: 'PRs' }),
      surface: { id: SURFACE_ID, operations: OPERATIONS, outputSchema: OUTPUT_SCHEMA },
    });
    expect(res.ok).toBe(false);
    if (res.ok === false) expect(res.error.code).toBe('SCHEMA_INVALID');
  });
});
