import type {
  LiveSurface,
  LiveSurfaceRun,
  LiveSurfaceSandboxSpec,
  LiveSurfaceSnapshot,
} from '@lobechat/types';
import { and, desc, eq, isNull } from 'drizzle-orm';

import {
  type LiveSurfaceRow,
  type LiveSurfaceRunRow,
  liveSurfaceRuns,
  liveSurfaces,
} from '../schemas/liveSurface';
import type { LobeChatDatabase } from '../type';

const DEFAULT_LIST_RUNS_LIMIT = 50;

const toLiveSurface = (row: LiveSurfaceRow): LiveSurface => ({
  createdAt: row.createdAt.toISOString(),
  fallback: row.fallback,
  id: row.id,
  latestOkRunId: row.latestOkRunId,
  latestRunId: row.latestRunId,
  operations: row.operations,
  outputSchema: row.outputSchema,
  ...(row.presentation ? { presentation: row.presentation } : {}),
  sandbox: row.sandbox,
  title: row.title,
  updatedAt: row.updatedAt.toISOString(),
  ...(row.workId ? { workId: row.workId } : {}),
});

const toLiveSurfaceRun = (row: LiveSurfaceRunRow): LiveSurfaceRun => ({
  createdAt: row.createdAt.toISOString(),
  ...(row.dataHash ? { dataHash: row.dataHash } : {}),
  ...(row.dataModel ? { dataModel: row.dataModel } : {}),
  ...(row.dataSourceRunId ? { dataSourceRunId: row.dataSourceRunId } : {}),
  ...(typeof row.durationMs === 'number' ? { durationMs: row.durationMs } : {}),
  ...(row.error ? { error: row.error } : {}),
  ...(row.fallback ? { fallback: row.fallback } : {}),
  ...(row.finishedAt ? { finishedAt: row.finishedAt.toISOString() } : {}),
  id: row.id,
  ...(row.logs ? { logs: row.logs } : {}),
  prevRunId: row.prevRunId,
  scriptHash: row.scriptHash,
  status: row.status,
  surfaceId: row.surfaceId,
  trigger: row.trigger,
  unchanged: row.unchanged,
});

export interface LiveSurfaceResolveRunDataResult {
  dataModel: Record<string, unknown> | null;
  run: LiveSurfaceRun | null;
  sourceRunId: string | null;
}

export class LiveSurfaceModel {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;
  private readonly workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
  }

  private ownershipCondition() {
    return this.workspaceId
      ? and(eq(liveSurfaces.userId, this.userId), eq(liveSurfaces.workspaceId, this.workspaceId))
      : and(eq(liveSurfaces.userId, this.userId), isNull(liveSurfaces.workspaceId));
  }

  async create(surface: LiveSurface, initialRun: LiveSurfaceRun): Promise<LiveSurfaceSnapshot> {
    await this.db.transaction(async (tx) => {
      await tx.insert(liveSurfaces).values({
        createdAt: new Date(surface.createdAt),
        fallback: surface.fallback,
        id: surface.id,
        latestOkRunId: surface.latestOkRunId,
        latestRunId: surface.latestRunId,
        operations: surface.operations,
        outputSchema: surface.outputSchema,
        presentation: surface.presentation ?? null,
        sandbox: surface.sandbox,
        title: surface.title,
        updatedAt: new Date(surface.updatedAt),
        userId: this.userId,
        workId: surface.workId ?? null,
        workspaceId: this.workspaceId ?? null,
      });

      await tx.insert(liveSurfaceRuns).values({
        createdAt: new Date(initialRun.createdAt),
        dataHash: initialRun.dataHash ?? null,
        dataModel: initialRun.dataModel ?? null,
        dataSourceRunId: initialRun.dataSourceRunId ?? null,
        durationMs: initialRun.durationMs ?? null,
        error: initialRun.error ?? null,
        fallback: initialRun.fallback ?? null,
        finishedAt: initialRun.finishedAt ? new Date(initialRun.finishedAt) : null,
        id: initialRun.id,
        logs: initialRun.logs ?? null,
        prevRunId: initialRun.prevRunId ?? null,
        scriptHash: initialRun.scriptHash,
        status: initialRun.status,
        surfaceId: surface.id,
        trigger: initialRun.trigger,
        unchanged: !!initialRun.unchanged,
        userId: this.userId,
      });
    });

    return {
      latestOkDataModel: initialRun.dataModel ?? null,
      latestOkRun: initialRun,
      latestRun: initialRun,
      runs: [initialRun],
      surface,
    };
  }

  async delete(surfaceId: string): Promise<void> {
    await this.db
      .delete(liveSurfaces)
      .where(and(eq(liveSurfaces.id, surfaceId), this.ownershipCondition()));
  }

  async findById(surfaceId: string): Promise<LiveSurface | null> {
    const [row] = await this.db
      .select()
      .from(liveSurfaces)
      .where(and(eq(liveSurfaces.id, surfaceId), this.ownershipCondition()))
      .limit(1);
    return row ? toLiveSurface(row) : null;
  }

  async findRunById(surfaceId: string, runId: string): Promise<LiveSurfaceRun | null> {
    const [row] = await this.db
      .select()
      .from(liveSurfaceRuns)
      .where(
        and(
          eq(liveSurfaceRuns.id, runId),
          eq(liveSurfaceRuns.surfaceId, surfaceId),
          eq(liveSurfaceRuns.userId, this.userId),
        ),
      )
      .limit(1);
    return row ? toLiveSurfaceRun(row) : null;
  }

  async getSnapshot(surfaceId: string, runLimit = DEFAULT_LIST_RUNS_LIMIT): Promise<LiveSurfaceSnapshot | null> {
    const surface = await this.findById(surfaceId);
    if (!surface) return null;

    const runs = await this.listRuns(surfaceId, runLimit);
    const latestRun = surface.latestRunId
      ? (runs.find((item) => item.id === surface.latestRunId) ??
        (await this.findRunById(surfaceId, surface.latestRunId)))
      : null;
    const latestOkRun = surface.latestOkRunId
      ? (runs.find((item) => item.id === surface.latestOkRunId) ??
        (await this.findRunById(surfaceId, surface.latestOkRunId)))
      : null;

    const latestOkDataModel = latestOkRun
      ? (await this.resolveRunData(surfaceId, latestOkRun.id)).dataModel
      : null;

    return {
      latestOkDataModel,
      latestOkRun,
      latestRun,
      runs,
      surface,
    };
  }

  async list(): Promise<LiveSurface[]> {
    const rows = await this.db
      .select()
      .from(liveSurfaces)
      .where(this.ownershipCondition())
      .orderBy(desc(liveSurfaces.updatedAt));
    return rows.map(toLiveSurface);
  }

  async listRuns(surfaceId: string, limit = DEFAULT_LIST_RUNS_LIMIT): Promise<LiveSurfaceRun[]> {
    const rows = await this.db
      .select()
      .from(liveSurfaceRuns)
      .where(and(eq(liveSurfaceRuns.surfaceId, surfaceId), eq(liveSurfaceRuns.userId, this.userId)))
      .orderBy(desc(liveSurfaceRuns.createdAt), desc(liveSurfaceRuns.id))
      .limit(limit);
    return rows.map(toLiveSurfaceRun);
  }

  /**
   * Appends a run and updates surface pointers. On `error`, `latestOkRunId` and `fallback` are
   * intentionally untouched so the card keeps rendering the last good snapshot.
   */
  async recordRun(
    surfaceId: string,
    run: LiveSurfaceRun,
    options?: { nextSandbox?: LiveSurfaceSandboxSpec; workId?: string },
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(liveSurfaceRuns).values({
        createdAt: new Date(run.createdAt),
        dataHash: run.dataHash ?? null,
        dataModel: run.dataModel ?? null,
        dataSourceRunId: run.dataSourceRunId ?? null,
        durationMs: run.durationMs ?? null,
        error: run.error ?? null,
        fallback: run.fallback ?? null,
        finishedAt: run.finishedAt ? new Date(run.finishedAt) : null,
        id: run.id,
        logs: run.logs ?? null,
        prevRunId: run.prevRunId ?? null,
        scriptHash: run.scriptHash,
        status: run.status,
        surfaceId,
        trigger: run.trigger,
        unchanged: !!run.unchanged,
        userId: this.userId,
      });

      const patch: Partial<typeof liveSurfaces.$inferInsert> = {
        latestRunId: run.id,
        updatedAt: new Date(run.finishedAt ?? run.createdAt),
        ...(options?.nextSandbox ? { sandbox: options.nextSandbox } : {}),
        ...(options?.workId ? { workId: options.workId } : {}),
      };

      if (run.status === 'ok') {
        patch.latestOkRunId = run.id;
        if (run.fallback) patch.fallback = run.fallback;
      }

      await tx
        .update(liveSurfaces)
        .set(patch)
        .where(and(eq(liveSurfaces.id, surfaceId), this.ownershipCondition()));
    });
  }

  /** O(1) snapshot resolution via `dataSourceRunId` when `unchanged === true`. */
  async resolveRunData(surfaceId: string, runId: string): Promise<LiveSurfaceResolveRunDataResult> {
    const run = await this.findRunById(surfaceId, runId);
    if (!run) return { dataModel: null, run: null, sourceRunId: null };

    if (run.dataModel) {
      return { dataModel: run.dataModel, run, sourceRunId: run.id };
    }
    if (run.dataSourceRunId) {
      const source = await this.findRunById(surfaceId, run.dataSourceRunId);
      return {
        dataModel: source?.dataModel ?? null,
        run,
        sourceRunId: source ? source.id : null,
      };
    }
    return { dataModel: null, run, sourceRunId: null };
  }

  async setWorkId(surfaceId: string, workId: string): Promise<void> {
    await this.db
      .update(liveSurfaces)
      .set({ workId })
      .where(and(eq(liveSurfaces.id, surfaceId), this.ownershipCondition()));
  }
}
