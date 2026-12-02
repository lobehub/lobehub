import type { ManagedDevicePhase } from '@lobechat/types';

/**
 * Managed cloud devices are devices the platform creates and runs in the
 * cloud. The open-source build has none, so every default below answers as if
 * the capability does not exist. A deployment that offers managed devices
 * overrides this module through its own `@/business/server/...` mapping.
 */

/** Whose managed devices a call is about: a person, or a workspace they act in. */
export interface ManagedDeviceScope {
  userId: string;
  /** Set for a workspace device. Not set for a personal device. */
  workspaceId?: string;
}

/** Why a managed device is no longer available to run on. */
export type ManagedDeviceUnavailableReason = 'ended' | 'frozen';

export interface ManagedDeviceProvider {
  /**
   * Why a device a run could not find is gone, when it was a managed device
   * whose service ended: `frozen` (paused, can still be restored) or `ended`
   * (deleted). `undefined` when the device is not one this deployment knows,
   * so the caller keeps its generic "device unavailable" answer. Optional:
   * a provider without it answers like `undefined`.
   */
  describeUnavailable?: (
    scope: ManagedDeviceScope,
    deviceId: string,
  ) => Promise<ManagedDeviceUnavailableReason | undefined>;
  /**
   * Whether this deployment offers managed cloud devices at all. Async: a
   * deployment may read this from its database.
   */
  isAvailable: () => Promise<boolean>;
  /** Phases of the caller's managed devices, keyed by `devices.deviceId`. */
  listStates: (scope: ManagedDeviceScope) => Promise<Record<string, ManagedDevicePhase>>;
  /**
   * Ask a managed device to run. Resolves when the request is accepted, not
   * when the device is online. Callers watch device presence for that.
   * A refusal the user can act on throws an error carrying `wakeRefusal`
   * (`ManagedDeviceWakeRefusal` in `@/server/services/deviceGateway/managedDeviceWake`).
   */
  wake: (scope: ManagedDeviceScope, deviceId: string) => Promise<void>;
}

export const managedDeviceProvider: ManagedDeviceProvider = {
  isAvailable: async () => false,
  listStates: async () => ({}),
  wake: async () => {},
};

/** Credentials a managed device presents to get its device-gateway token. */
export interface ManagedDeviceTokenRequest {
  deviceId: string;
  secret: string;
}

export type ManagedDeviceTokenResult =
  /** `expiresAt` is an RFC 3339 timestamp. */
  | { expiresAt: string; status: 'issued'; token: string }
  /** The device does not exist or the secret does not match. */
  | { status: 'invalid-credentials' }
  /** This deployment does not offer managed devices. */
  | { status: 'unavailable' };

/**
 * Exchange a managed device's credentials for a short-lived connect token.
 * Sign the token with `signManagedDeviceToken` (`@/libs/trpc/utils/internalJwt`).
 * Server login verifiers reject its `purpose`. A token signed in a different
 * way can pass as a user login.
 */
export const exchangeManagedDeviceToken = async (
  _request: ManagedDeviceTokenRequest,
): Promise<ManagedDeviceTokenResult> => ({ status: 'unavailable' });

/**
 * A managed cloud device whose `devices` row was just deleted. `userId` is the
 * row's own user (for a workspace device, the member who enrolled it), not
 * necessarily the member who removed it.
 */
export interface ManagedDeviceRemoval extends ManagedDeviceScope {
  deviceId: string;
}

/**
 * Called after a user removes a managed cloud device (`removeDevice`,
 * `removeWorkspaceDevice`), so the deployment can release whatever backs the
 * device. The row is already gone when this runs. A rejection is logged and
 * does not fail the removal. It runs inside the request, so return when the
 * release is recorded, not when it completes.
 *
 * Rows deleted in other ways (a member leaves a workspace, a user or
 * workspace is deleted) do not call it. The deployment reconciles those.
 */
export const onManagedDeviceRemoved = async (_removal: ManagedDeviceRemoval): Promise<void> => {};

/** Lifecycle phases reported by a managed cloud device environment build. */
export type ManagedDeviceEnvBuildPhase =
  | 'ENV_BUILD_PHASE_UNSPECIFIED'
  | 'ENV_BUILD_PHASE_PENDING'
  | 'ENV_BUILD_PHASE_RUNNING'
  | 'ENV_BUILD_PHASE_SUCCEEDED'
  | 'ENV_BUILD_PHASE_FAILED'
  | 'ENV_BUILD_PHASE_CANCELLED';

export interface ManagedDeviceEnvBuildCacheStats {
  hits?: number;
  misses?: number;
  restoredBytes?: string;
  savedBytes?: string;
}

export interface ManagedDeviceEnvBuildPhaseDurations {
  buildMs?: string;
  pushMs?: string;
  queuedMs?: string;
  setupMs?: string;
  totalMs?: string;
}

export interface ManagedDeviceEnvBuildStep {
  cached?: boolean;
  durationMs?: string;
  errorMessage?: string;
  name?: string;
  status?: string;
}

/** Sanitized read-only summary of a managed cloud device environment build. */
export interface ManagedDeviceEnvBuildStatusSummary {
  buildKey?: string;
  cacheStats?: ManagedDeviceEnvBuildCacheStats;
  createdAt?: string;
  deduplicated?: boolean;
  deduplicatedFromBuildId?: string;
  envId?: string;
  envRevisionId?: string;
  errorMessage?: string;
  failedStep?: string;
  finishedAt?: string;
  id: string;
  phase: ManagedDeviceEnvBuildPhase;
  phaseDurations?: ManagedDeviceEnvBuildPhaseDurations;
  startedAt?: string;
  steps: ManagedDeviceEnvBuildStep[];
  updatedAt?: string;
}

export interface ManagedDeviceEnvBuildLogsOptions {
  limitBytes?: number;
  logOffset?: string;
}

/**
 * Read-only incremental build log chunk returned by the managed device slot.
 * Never includes plaintext secret values.
 */
export interface ManagedDeviceEnvBuildLogsResult {
  archived?: boolean;
  content?: string;
  eof?: boolean;
  nextOffset?: string;
}

export const MANAGED_DEVICE_ENV_BUILD_UNSUPPORTED =
  'Managed cloud device environment builds are not available in this deployment';

/**
 * Read-only EnvBuild status inspection for Agent diagnostic tools & `lh` CLI.
 * The open-source default reports the capability as unavailable.
 */
export const getEnvironmentBuildStatus = async (
  _scope: ManagedDeviceScope,
  _buildId: string,
): Promise<ManagedDeviceEnvBuildStatusSummary> => {
  throw new Error(MANAGED_DEVICE_ENV_BUILD_UNSUPPORTED);
};

/**
 * Read-only incremental EnvBuild log inspection for Agent diagnostic tools & `lh` CLI.
 * The open-source default reports the capability as unavailable.
 */
export const getEnvironmentBuildLogs = async (
  _scope: ManagedDeviceScope,
  _buildId: string,
  _options?: ManagedDeviceEnvBuildLogsOptions,
): Promise<ManagedDeviceEnvBuildLogsResult> => {
  throw new Error(MANAGED_DEVICE_ENV_BUILD_UNSUPPORTED);
};
