import type { A2uiOperation, A2uiPresentation, A2uiSurfaceRecord } from '@lobehub/a2ui';

/**
 * Execution environment inherited from the creating Agent's `ExecutionPlan`
 * (`executionTargetToRuntimeMode`).
 */
export type LiveSurfaceRuntimeTarget = 'cloud_sandbox' | 'device_sandbox';

export interface LiveSurfaceSandboxSpec {
  /** Explicit network domain allowlist mapped to sandbox policy. */
  allowedNetworkDomains: string[];
  /** Command argv executed inside the sandbox (e.g. `['python3', 'fetch.py']`). */
  command: string[];
  /** Authorized credential env-var names allowed into the sandbox. */
  credentialKeys: string[];
  /** Bound device id when `runtime === 'device_sandbox'`. */
  deviceId?: string;
  /** Primary script path relative to `/workspace/script`. */
  entryFile: string;
  /** Script source files written read-only under `/workspace/script`. */
  files: Record<string, string>;
  runtime: LiveSurfaceRuntimeTarget;
  /** SHA-256 of canonical `files` + `command`, stamped on every Run for auditability. */
  scriptHash: string;
  /** Execution timeout in ms (default 30_000, max 120_000). */
  timeoutMs: number;
}

export type LiveSurfaceSandboxInput = Omit<LiveSurfaceSandboxSpec, 'scriptHash' | 'timeoutMs'> & {
  timeoutMs?: number;
};

/**
 * A dynamic A2UI surface whose UI skeleton (`operations`) and data contract (`outputSchema`) are
 * immutable after creation, while its backing sandbox script refreshes `dataModel` on demand.
 */
export interface LiveSurface {
  createdAt: string;
  fallback: string;
  id: string;
  latestOkRunId: string | null;
  latestRunId: string | null;
  operations: A2uiOperation[];
  outputSchema: Record<string, unknown>;
  presentation?: A2uiPresentation;
  sandbox: LiveSurfaceSandboxSpec;
  title: string;
  updatedAt: string;
  workId?: string;
}

export type LiveSurfaceRunTrigger = 'initial' | 'manual' | 'repair';
export type LiveSurfaceRunStatus = 'error' | 'ok' | 'running';

export type LiveSurfaceRunErrorCode =
  | 'A2UI_SAFETY_INVALID'
  | 'DEVICE_OFFLINE'
  | 'INVALID_OUTPUT'
  | 'SANDBOX_EXIT'
  | 'SANDBOX_TIMEOUT'
  | 'SANDBOX_UNAVAILABLE'
  | 'SCHEMA_INVALID';

export interface LiveSurfaceRunError {
  code: LiveSurfaceRunErrorCode;
  details?: string[];
  message: string;
}

export interface LiveSurfaceRunLogs {
  stderr: string;
  stdout: string;
}

/**
 * Append-only execution snapshot of a LiveSurface. When `dataHash` matches the prior ok run,
 * `unchanged: true` is recorded, `dataModel` is omitted, and `dataSourceRunId` points directly to
 * the run holding the snapshot (O(1) resolution).
 */
export interface LiveSurfaceRun {
  createdAt: string;
  dataHash?: string;
  dataModel?: Record<string, unknown>;
  dataSourceRunId?: string;
  durationMs?: number;
  error?: LiveSurfaceRunError;
  fallback?: string;
  finishedAt?: string;
  id: string;
  logs?: LiveSurfaceRunLogs;
  prevRunId?: string | null;
  scriptHash: string;
  status: LiveSurfaceRunStatus;
  surfaceId: string;
  trigger: LiveSurfaceRunTrigger;
  unchanged?: boolean;
}

export interface LiveSurfaceSnapshot {
  latestOkDataModel: Record<string, unknown> | null;
  latestOkRun: LiveSurfaceRun | null;
  latestRun: LiveSurfaceRun | null;
  runs: LiveSurfaceRun[];
  surface: LiveSurface;
}

export interface CreateLiveSurfaceInput {
  id?: string;
  operations: A2uiOperation[];
  outputSchema: Record<string, unknown>;
  presentation?: A2uiPresentation;
  sandbox: LiveSurfaceSandboxInput;
  title: string;
  workId?: string;
}

export type CreateLiveSurfaceResult =
  | {
      run: LiveSurfaceRun;
      snapshot: LiveSurfaceSnapshot;
      success: true;
      surface: LiveSurface;
    }
  | {
      error: LiveSurfaceRunError;
      logs?: LiveSurfaceRunLogs;
      success: false;
    };

export interface RefreshLiveSurfaceInput {
  surfaceId: string;
  trigger?: Exclude<LiveSurfaceRunTrigger, 'initial'>;
}

export interface RefreshLiveSurfaceResult {
  run: LiveSurfaceRun;
  snapshot: LiveSurfaceSnapshot;
}

export interface RepairLiveSurfaceScriptInput {
  sandbox: LiveSurfaceSandboxInput;
  surfaceId: string;
}

export type RepairLiveSurfaceScriptResult =
  | {
      run: LiveSurfaceRun;
      snapshot: LiveSurfaceSnapshot;
      success: true;
    }
  | {
      error: LiveSurfaceRunError;
      logs?: LiveSurfaceRunLogs;
      success: false;
    };

export interface LiveSurfaceToolState {
  liveSurfaceId?: string;
  surface: A2uiSurfaceRecord;
}
