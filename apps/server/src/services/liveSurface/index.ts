import type {
  CreateLiveSurfaceInput,
  CreateLiveSurfaceResult,
  LiveSurface,
  LiveSurfaceRun,
  LiveSurfaceRunError,
  LiveSurfaceRunLogs,
  LiveSurfaceRunTrigger,
  LiveSurfaceSandboxSpec,
  LiveSurfaceSnapshot,
  RefreshLiveSurfaceInput,
  RefreshLiveSurfaceResult,
  RepairLiveSurfaceScriptInput,
  RepairLiveSurfaceScriptResult,
} from '@lobechat/types';

import {
  LiveSurfaceModel,
  type LiveSurfaceResolveRunDataResult,
} from '@/database/models/liveSurface';
import { WorkModel } from '@/database/models/work';
import type { LobeChatDatabase } from '@/database/type';
import { idGenerator } from '@/database/utils/idGenerator';

import {
  normalizeSandboxSpec,
  validateLiveSurfaceOutput,
  validateSkeletonOperations,
} from './validation';

export interface ServerLiveSurfaceSandboxRequest {
  prevDataModel: Record<string, unknown> | null;
  runId: string;
  sandbox: LiveSurfaceSandboxSpec;
  surfaceId: string;
  trigger: LiveSurfaceRunTrigger;
  userId: string;
  workspaceId?: string;
}

export type ServerLiveSurfaceSandboxResult =
  | {
      durationMs: number;
      logs: LiveSurfaceRunLogs;
      ok: true;
      rawOutput: Buffer | string;
    }
  | {
      durationMs: number;
      error: LiveSurfaceRunError;
      logs: LiveSurfaceRunLogs;
      ok: false;
    };

export type ServerLiveSurfaceSandboxExecutor = (
  request: ServerLiveSurfaceSandboxRequest,
) => Promise<ServerLiveSurfaceSandboxResult>;

const defaultSandboxExecutor: ServerLiveSurfaceSandboxExecutor = async ({ sandbox }) => ({
  durationMs: 0,
  error: {
    code: sandbox.runtime === 'device_sandbox' ? 'DEVICE_OFFLINE' : 'SANDBOX_UNAVAILABLE',
    message:
      sandbox.runtime === 'device_sandbox'
        ? 'Bound device sandbox is offline; refresh from the bound desktop device or reconnect it.'
        : 'Cloud sandbox executor is not configured on this server instance.',
  },
  logs: { stderr: '', stdout: '' },
  ok: false,
});

/** Process-wide single-flight map keyed by `${userId}:${surfaceId}` to prevent concurrent refresh storms. */
const inFlightRefreshes = new Map<string, Promise<RefreshLiveSurfaceResult>>();

export interface LiveSurfaceProvenance {
  agentId?: string | null;
  messageId?: string | null;
  rootOperationId?: string | null;
  threadId?: string | null;
  toolCallId?: string | null;
  topicId?: string | null;
}

export class LiveSurfaceService {
  private readonly executeSandbox: ServerLiveSurfaceSandboxExecutor;
  private readonly model: LiveSurfaceModel;
  private readonly userId: string;
  private readonly workModel: WorkModel;
  private readonly workspaceId?: string;

  constructor(
    db: LobeChatDatabase,
    userId: string,
    workspaceId?: string,
    options?: {
      executeSandbox?: ServerLiveSurfaceSandboxExecutor;
      model?: LiveSurfaceModel;
      workModel?: WorkModel;
    },
  ) {
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.model = options?.model ?? new LiveSurfaceModel(db, userId, workspaceId);
    this.workModel = options?.workModel ?? new WorkModel(db, userId, workspaceId);
    this.executeSandbox = options?.executeSandbox ?? defaultSandboxExecutor;
  }

  async create(
    input: CreateLiveSurfaceInput,
    provenance?: LiveSurfaceProvenance,
  ): Promise<CreateLiveSurfaceResult> {
    const operations = validateSkeletonOperations(input.operations);
    const sandbox = normalizeSandboxSpec(input.sandbox);
    const surfaceId = input.id?.trim() || idGenerator('liveSurfaces');
    const runId = idGenerator('liveSurfaceRuns');
    const createdAt = new Date().toISOString();

    const execResult = await this.executeSandbox({
      prevDataModel: null,
      runId,
      sandbox,
      surfaceId,
      trigger: 'initial',
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    if (execResult.ok === false) {
      return { error: execResult.error, logs: execResult.logs, success: false };
    }

    const validation = await validateLiveSurfaceOutput({
      prevOkRun: null,
      rawBytes: execResult.rawOutput,
      surface: { id: surfaceId, operations, outputSchema: input.outputSchema },
    });

    if (validation.ok === false) {
      return { error: validation.error, logs: execResult.logs, success: false };
    }

    const finishedAt = new Date().toISOString();
    const run: LiveSurfaceRun = {
      createdAt,
      dataHash: validation.dataHash,
      dataModel: validation.dataModel,
      durationMs: execResult.durationMs,
      fallback: validation.fallback,
      finishedAt,
      id: runId,
      logs: execResult.logs,
      prevRunId: null,
      scriptHash: sandbox.scriptHash,
      status: 'ok',
      surfaceId,
      trigger: 'initial',
      unchanged: false,
    };

    const surface: LiveSurface = {
      createdAt,
      fallback: validation.fallback,
      id: surfaceId,
      latestOkRunId: run.id,
      latestRunId: run.id,
      operations,
      outputSchema: input.outputSchema,
      ...(input.presentation ? { presentation: input.presentation } : {}),
      sandbox,
      title: input.title.trim() || surfaceId,
      updatedAt: finishedAt,
      ...(input.workId ? { workId: input.workId } : {}),
    };

    const snapshot = await this.model.create(surface, run);

    // Register as an independent `live_report` Work so it appears in Workspace Gallery & Pins.
    const registeredWork = await this.workModel
      .registerLiveReport({
        agentId: provenance?.agentId,
        changeType: 'created',
        description: surface.fallback,
        latestOkRunId: run.id,
        messageId: provenance?.messageId,
        rootOperationId: provenance?.rootOperationId,
        surfaceId: surface.id,
        threadId: provenance?.threadId,
        title: surface.title,
        toolCallId: provenance?.toolCallId,
        toolIdentifier: 'lobe-a2ui',
        toolName: 'createLiveSurface',
        topicId: provenance?.topicId,
      })
      .catch((error) => {
        console.error('[LiveSurfaceService] registerLiveReport on create failed:', error);
        return null;
      });

    if (registeredWork?.id) {
      await this.model.setWorkId(surface.id, registeredWork.id);
      surface.workId = registeredWork.id;
    }

    return { run, snapshot, success: true, surface };
  }

  delete(surfaceId: string): Promise<void> {
    return this.model.delete(surfaceId);
  }

  get(surfaceId: string): Promise<LiveSurfaceSnapshot | null> {
    return this.model.getSnapshot(surfaceId);
  }

  list(): Promise<LiveSurface[]> {
    return this.model.list();
  }

  listRuns(surfaceId: string, limit?: number): Promise<LiveSurfaceRun[]> {
    return this.model.listRuns(surfaceId, limit);
  }

  async refresh({
    surfaceId,
    trigger = 'manual',
  }: RefreshLiveSurfaceInput): Promise<RefreshLiveSurfaceResult> {
    const lockKey = `${this.userId}:${surfaceId}`;
    const existing = inFlightRefreshes.get(lockKey);
    if (existing) return existing;

    const promise = this.executeRefresh(surfaceId, trigger).finally(() => {
      inFlightRefreshes.delete(lockKey);
    });
    inFlightRefreshes.set(lockKey, promise);
    return promise;
  }

  async repairScript({
    sandbox: sandboxInput,
    surfaceId,
  }: RepairLiveSurfaceScriptInput): Promise<RepairLiveSurfaceScriptResult> {
    const surface = await this.model.findById(surfaceId);
    if (!surface) {
      return {
        error: { code: 'INVALID_OUTPUT', message: `LiveSurface "${surfaceId}" not found` },
        success: false,
      };
    }

    const nextSandbox = normalizeSandboxSpec(sandboxInput);
    const prevOkRun = surface.latestOkRunId
      ? await this.model.findRunById(surfaceId, surface.latestOkRunId)
      : null;
    const prevDataModel = prevOkRun
      ? (await this.model.resolveRunData(surfaceId, prevOkRun.id)).dataModel
      : null;

    const runId = idGenerator('liveSurfaceRuns');
    const createdAt = new Date().toISOString();

    const execResult = await this.executeSandbox({
      prevDataModel,
      runId,
      sandbox: nextSandbox,
      surfaceId,
      trigger: 'repair',
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    if (execResult.ok === false) {
      return { error: execResult.error, logs: execResult.logs, success: false };
    }

    const validation = await validateLiveSurfaceOutput({
      prevOkRun,
      rawBytes: execResult.rawOutput,
      surface,
    });

    if (validation.ok === false) {
      return { error: validation.error, logs: execResult.logs, success: false };
    }

    const finishedAt = new Date().toISOString();
    const run: LiveSurfaceRun = {
      createdAt,
      dataHash: validation.dataHash,
      ...(validation.unchanged
        ? { dataSourceRunId: validation.dataSourceRunId, unchanged: true }
        : { dataModel: validation.dataModel, unchanged: false }),
      durationMs: execResult.durationMs,
      fallback: validation.fallback,
      finishedAt,
      id: runId,
      logs: execResult.logs,
      prevRunId: prevOkRun?.id ?? null,
      scriptHash: nextSandbox.scriptHash,
      status: 'ok',
      surfaceId,
      trigger: 'repair',
    };

    await this.model.recordRun(surfaceId, run, { nextSandbox });

    if (!validation.unchanged) {
      await this.syncWorkSummary(surface, run);
    }

    const snapshot = (await this.model.getSnapshot(surfaceId))!;
    return { run, snapshot, success: true };
  }

  resolveRunData(surfaceId: string, runId: string): Promise<LiveSurfaceResolveRunDataResult> {
    return this.model.resolveRunData(surfaceId, runId);
  }

  private async executeRefresh(
    surfaceId: string,
    trigger: 'manual' | 'repair',
  ): Promise<RefreshLiveSurfaceResult> {
    const surface = await this.model.findById(surfaceId);
    if (!surface) {
      throw new Error(`LiveSurface "${surfaceId}" not found`);
    }

    const prevOkRun = surface.latestOkRunId
      ? await this.model.findRunById(surfaceId, surface.latestOkRunId)
      : null;
    const prevDataModel = prevOkRun
      ? (await this.model.resolveRunData(surfaceId, prevOkRun.id)).dataModel
      : null;

    const runId = idGenerator('liveSurfaceRuns');
    const createdAt = new Date().toISOString();

    const execResult = await this.executeSandbox({
      prevDataModel,
      runId,
      sandbox: surface.sandbox,
      surfaceId,
      trigger,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    const finishedAt = new Date().toISOString();

    if (execResult.ok === false) {
      const failedRun: LiveSurfaceRun = {
        createdAt,
        durationMs: execResult.durationMs,
        error: execResult.error,
        finishedAt,
        id: runId,
        logs: execResult.logs,
        prevRunId: prevOkRun?.id ?? null,
        scriptHash: surface.sandbox.scriptHash,
        status: 'error',
        surfaceId,
        trigger,
      };
      await this.model.recordRun(surfaceId, failedRun);
      const snapshot = (await this.model.getSnapshot(surfaceId))!;
      return { run: failedRun, snapshot };
    }

    const validation = await validateLiveSurfaceOutput({
      prevOkRun,
      rawBytes: execResult.rawOutput,
      surface,
    });

    if (validation.ok === false) {
      const failedRun: LiveSurfaceRun = {
        createdAt,
        durationMs: execResult.durationMs,
        error: validation.error,
        finishedAt,
        id: runId,
        logs: execResult.logs,
        prevRunId: prevOkRun?.id ?? null,
        scriptHash: surface.sandbox.scriptHash,
        status: 'error',
        surfaceId,
        trigger,
      };
      await this.model.recordRun(surfaceId, failedRun);
      const snapshot = (await this.model.getSnapshot(surfaceId))!;
      return { run: failedRun, snapshot };
    }

    const okRun: LiveSurfaceRun = {
      createdAt,
      dataHash: validation.dataHash,
      ...(validation.unchanged
        ? { dataSourceRunId: validation.dataSourceRunId, unchanged: true }
        : { dataModel: validation.dataModel, unchanged: false }),
      durationMs: execResult.durationMs,
      fallback: validation.fallback,
      finishedAt,
      id: runId,
      logs: execResult.logs,
      prevRunId: prevOkRun?.id ?? null,
      scriptHash: surface.sandbox.scriptHash,
      status: 'ok',
      surfaceId,
      trigger,
    };

    await this.model.recordRun(surfaceId, okRun);

    if (!validation.unchanged) {
      await this.syncWorkSummary(surface, okRun);
    }

    const snapshot = (await this.model.getSnapshot(surfaceId))!;
    return { run: okRun, snapshot };
  }

  private async syncWorkSummary(surface: LiveSurface, run: LiveSurfaceRun): Promise<void> {
    await this.workModel
      .registerLiveReport({
        changeType: 'updated',
        description: run.fallback ?? surface.fallback,
        latestOkRunId: run.id,
        surfaceId: surface.id,
        title: surface.title,
        toolIdentifier: 'lobe-a2ui',
        toolName: run.trigger === 'repair' ? 'repairLiveSurfaceScript' : 'refreshLiveSurface',
      })
      .catch((error) => {
        console.error('[LiveSurfaceService] registerLiveReport sync failed:', error);
      });
  }
}

export * from './validation';
