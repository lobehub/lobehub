import type { LobeChatDatabase } from '@lobechat/database';
import type { ManagedDevicePhase, ManagedDeviceRuntimeInfo } from '@lobechat/types';

export type { ManagedDeviceRuntimeInfo } from '@lobechat/types';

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

/**
 * A workspace managed cloud device whose `visibility` is changing. `userId` is
 * the enrolling member (`devices.userId`). `db` is the transaction changing
 * `devices.visibility`, so the deployment can update companion rows atomically.
 */
export interface ManagedDeviceVisibilityChange {
  db: LobeChatDatabase;
  deviceId: string;
  userId: string;
  visibility: 'private' | 'public';
  workspaceId: string;
}

/** Why a managed device is no longer available to run on. */
export type ManagedDeviceUnavailableReason = 'ended' | 'frozen';

/** One member activity sample on a shared managed cloud device. */
export interface ManagedDeviceMemberActivity {
  activityType: string;
  deviceId: string;
  durationMs?: number;
  userId: string;
  workspaceId?: string;
}

export interface ManagedDeviceProvider {
  /**
   * Optional workspace member access gate checked before operating or
   * dispatching work to a shared managed cloud device. Throws an Error whose
   * message explains the refusal when the member may not use the device.
   */
  assertMemberAccess?: (scope: ManagedDeviceScope, deviceId: string) => Promise<void>;
  /**
   * Optional hook invoked before changing a workspace managed cloud device's
   * visibility (`setWorkspaceDeviceVisibility`). Runs outside the database
   * transaction so the deployment can synchronize external provider state
   * (such as Data Plane access labels) and fail closed before committing.
   */
  beforeVisibilityChange?: (change: Omit<ManagedDeviceVisibilityChange, 'db'>) => Promise<void>;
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
  /**
   * Phases and configured specs of the caller's managed devices, keyed by
   * `devices.deviceId`. Optional: when omitted, callers fall back to
   * {@link listStates} for phases only.
   */
  listRuntimeInfo?: (
    scope: ManagedDeviceScope,
  ) => Promise<Record<string, ManagedDeviceRuntimeInfo>>;
  /** Phases of the caller's managed devices, keyed by `devices.deviceId`. */
  listStates: (scope: ManagedDeviceScope) => Promise<Record<string, ManagedDevicePhase>>;
  /**
   * Called when a workspace managed cloud device's visibility changes
   * (`setWorkspaceDeviceVisibility`). Runs in the same transaction as the
   * `devices.visibility` update, so a rejection rolls back both writes.
   * Optional: a provider without it leaves companion rows unchanged.
   */
  onVisibilityChanged?: (change: ManagedDeviceVisibilityChange) => Promise<void>;
  /**
   * Optional hook recording member usage activity on a managed cloud device
   * (e.g. tool execution duration). Best-effort; callers ignore rejections.
   */
  recordMemberActivity?: (activity: ManagedDeviceMemberActivity) => Promise<void>;
  /**
   * Low-cardinality labels a deployment attaches to managed-device wake
   * metrics (for example, device tier or product class). Must return only
   * bounded enum values, never user or device identifiers. Optional: a
   * provider without it adds no extra labels.
   */
  resolveWakeMetricAttributes?: (
    scope: ManagedDeviceScope,
    deviceId: string,
  ) => Promise<Record<string, string> | undefined> | Record<string, string> | undefined;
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
