/**
 * What a device grant lets its requester do on the device.
 *
 * - `exec`: run commands on it from elsewhere (`lh device exec`).
 * - `run`: have an Agent run on it, in one directory.
 * - `view`: watch its screen.
 * - `control`: watch its screen and use its pointer and keyboard.
 */
export type DeviceGrantAction = 'control' | 'exec' | 'run' | 'view';

/**
 * How far a device owner's approval reaches, narrowest first. Every grant is
 * for one requester on one device; the scope says which of that person's runs
 * it covers. Expiry is separate: any scope may also carry an end date.
 *
 * - `once`: a single use. For `lh device exec`, one command session; for a run
 *   on the device, the one Channel job that asked.
 * - `operation`: every command of the agent run that asked, until it ends.
 *   `exec` only: a run is approved before it has an operation, and `once`
 *   already covers the whole of it.
 * - `channel`: the requester's runs of one Agent in one Channel.
 * - `agent`: the requester's runs of one Agent, wherever they start.
 * - `user`: everything the requester does, their own terminal included.
 */
export type DeviceGrantScope = 'agent' | 'channel' | 'once' | 'operation' | 'user';

/**
 * Who owns a physical or managed cloud device entity:
 * - `user`: owned by a person (personal laptop, personal cloud machine, or a
 *   person's own server shared into a workspace). Can be bound to any workspace
 *   the owner belongs to.
 * - `workspace`: organization-owned asset (workspace-paid managed cloud device,
 *   or a team server enrolled/transferred explicitly as a workspace asset).
 *   Locked strictly inside that workspace; never shared outward.
 */
export const DEVICE_OWNER_TYPES = ['user', 'workspace'] as const;
export type DeviceOwnerType = (typeof DEVICE_OWNER_TYPES)[number];

/** Access action evaluated by the server-side device access resolver. */
export type DeviceAccessAction = 'exec' | 'manage' | 'operate' | 'run' | 'stream' | 'view';

/**
 * Explicit execution context carried with every server-to-device dispatch so
 * single-connection devices never infer workspace ownership or directory bounds
 * from which gateway socket a frame arrived on.
 */
export interface DeviceDispatchContext {
  /** Approved directory roots from the canonical device's `workingDirs` / `defaultCwd`. */
  allowedRoots?: string[];
  /** Verified user who initiated the call (for audit and callback attribution). */
  callerUserId: string;
  /** Revision hash of the binding/grants that authorized this dispatch. */
  grantRevision?: string;
  /** Target workspace scope; undefined for personal-scope calls. */
  workspaceId?: string;
}
