/**
 * How many of their own machines (desktop app, CLI) a user or a workspace may
 * keep registered. Managed cloud devices are not counted here; they have their
 * own limits. The open-source build sets no limit; a deployment that sells
 * plans overrides this module through its own `@/business/server/...` mapping.
 */

/** Whose device pool a registration writes to. */
export interface OwnDeviceLimitScope {
  userId: string;
  /** Set for a workspace's pool; absent for the user's personal devices. */
  workspaceId?: string;
}

/** Own devices the pool may hold; `null` = no limit. */
export const getOwnDeviceLimit = async (_scope: OwnDeviceLimitScope): Promise<number | null> =>
  null;
