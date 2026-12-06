import { type DeviceAttachment } from './ExecutionRuntime/types';

export const RemoteDeviceIdentifier = 'lobe-remote-device';

export const RemoteDeviceApiName = {
  activateDevice: 'activateDevice',
  getEnvironmentBuildLogs: 'getEnvironmentBuildLogs',
  getEnvironmentBuildStatus: 'getEnvironmentBuildStatus',
  listOnlineDevices: 'listOnlineDevices',
} as const;

export type RemoteDeviceApiNameType =
  (typeof RemoteDeviceApiName)[keyof typeof RemoteDeviceApiName];

/** Plugin state produced by the `listOnlineDevices` API. */
export interface ListOnlineDevicesState {
  devices?: DeviceAttachment[];
}

/** Arguments accepted by the `activateDevice` API. */
export interface ActivateDeviceParams {
  deviceId: string;
}

/** Plugin state produced by the `activateDevice` API. */
export interface ActivateDeviceState {
  activatedDevice?: DeviceAttachment;
  metadata?: { activeDeviceId?: string };
}

/** Arguments accepted by the `getEnvironmentBuildStatus` API. */
export interface GetEnvironmentBuildStatusParams {
  buildId: string;
}

/** Sanitized read-only environment build step summary. */
export interface EnvironmentBuildStepSummary {
  cached?: boolean;
  durationMs?: string;
  errorMessage?: string;
  name?: string;
  status?: string;
}

/** Sanitized read-only environment build status summary (never exposes secrets). */
export interface EnvironmentBuildStatusSummary {
  buildKey?: string;
  cacheStats?: {
    hits?: number;
    misses?: number;
    restoredBytes?: string;
    savedBytes?: string;
  };
  createdAt?: string;
  deduplicated?: boolean;
  deduplicatedFromBuildId?: string;
  envId?: string;
  envRevisionId?: string;
  errorMessage?: string;
  failedStep?: string;
  finishedAt?: string;
  id: string;
  phase: string;
  phaseDurations?: {
    buildMs?: string;
    pushMs?: string;
    queuedMs?: string;
    setupMs?: string;
    totalMs?: string;
  };
  startedAt?: string;
  steps: EnvironmentBuildStepSummary[];
  updatedAt?: string;
}

/** Plugin state produced by the `getEnvironmentBuildStatus` API. */
export interface GetEnvironmentBuildStatusState {
  build?: EnvironmentBuildStatusSummary;
}

/** Arguments accepted by the `getEnvironmentBuildLogs` API. */
export interface GetEnvironmentBuildLogsParams {
  buildId: string;
  limitBytes?: number;
  logOffset?: string;
}

/** Sanitized read-only incremental environment build logs chunk. */
export interface EnvironmentBuildLogsChunk {
  archived?: boolean;
  content?: string;
  eof?: boolean;
  nextOffset?: string;
}

/** Plugin state produced by the `getEnvironmentBuildLogs` API. */
export interface GetEnvironmentBuildLogsState {
  buildId?: string;
  logs?: EnvironmentBuildLogsChunk;
}
