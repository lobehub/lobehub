import type { WorkingDirEntry } from '@lobechat/types';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import type { SQL } from 'drizzle-orm';
import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';

import type { DeviceItem } from '../schemas';
import {
  agents,
  devices,
  environmentInstances,
  projectEnvironments,
  projects,
  projectWorkingDirectories,
  workspaces,
} from '../schemas';
import type { LobeChatDatabase } from '../type';
import { buildWorkspaceWhere } from '../utils/workspace';

export type DeviceVisibility = 'private' | 'public';

/**
 * A workspace enrollment collided with ANOTHER member's PRIVATE row.
 * `registerWorkspaceDevice` fails closed on this instead of mutating the row —
 * deviceId is client-supplied, so treating the collision as "same physical
 * machine" would let any member expose a device its enroller kept private.
 * Routers map this to a CONFLICT response telling the caller to ask the
 * enroller (or an owner) to publish the device first.
 */
export class WorkspaceDevicePrivateConflictError extends Error {
  constructor(deviceId: string) {
    super(
      `Device "${deviceId}" is already privately enrolled by another workspace member — ask them (or a workspace owner) to publish it first.`,
    );
    this.name = 'WorkspaceDevicePrivateConflictError';
  }
}

/**
 * A registration named the `deviceId` of an existing managed cloud device.
 * The platform owns that row — its identity and machine-reported fields come
 * from the managed device provider, not from a client — so `register` and
 * `registerWorkspaceDevice` leave it untouched and fail with this instead.
 * Routers map it to a CONFLICT response.
 */
export class ManagedDeviceRegistrationConflictError extends Error {
  constructor(deviceId: string) {
    super(
      `Device "${deviceId}" is a managed cloud device and cannot be registered by a client — use a different device id.`,
    );
    this.name = 'ManagedDeviceRegistrationConflictError';
  }
}

/**
 * Upsert guard for both registration paths: the conflict update applies only
 * when the stored row is not a managed cloud device. Checked in the same
 * statement as the write, so no registration racing a managed device's
 * creation can overwrite it.
 */
const notManagedRow = ne(devices.identitySource, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE);

export interface RegisterDeviceParams {
  /** CPU architecture reported by the client (`process.arch`); optional for older clients. */
  architecture?: string | null;
  deviceId: string;
  hostname?: string | null;
  identitySource: string;
  /** Extensible client-reported info bag (app version, runtime versions, OS release). */
  metadata?: Record<string, string> | null;
  platform?: string | null;
}

/**
 * Re-registration merges the reported bag instead of replacing it: the desktop
 * app (`appVersion`) and `lh connect` (`cliVersion`) share one row on the same
 * machine, and whichever connects last must not erase the other's version.
 * Keys a client reports again are overwritten; `undefined` leaves the bag alone.
 */
const mergeReportedMetadata = (metadata: RegisterDeviceParams['metadata']) =>
  metadata ? sql`coalesce(${devices.metadata}, '{}'::jsonb) || excluded.metadata` : undefined;

/** Columns the user owns — never overwritten by an auto-register upsert. */
export interface UpdateDeviceParams {
  defaultCwd?: string | null;
  friendlyName?: string | null;
  workingDirs?: WorkingDirEntry[];
}

/**
 * Raised by {@link deleteDevicesWhere} when a device still has project folders
 * bound to it and the caller did not confirm unbinding them. The removal UI
 * lists those folders (see `DeviceModel.listBoundDirectories`) and retries
 * with the confirmation.
 */
export class DeviceHasBoundDirectoriesError extends Error {
  constructor() {
    super(
      'This device still has project folders bound to it. Confirm unbinding them to remove the device.',
    );
    this.name = 'DeviceHasBoundDirectoriesError';
  }
}

export interface BoundDirectory {
  name: string;
  path: string;
  projectId: string;
  projectName: string;
}

export interface BoundDirectoriesSummary {
  /** Folders the caller may see: their own projects and public ones. */
  directories: BoundDirectory[];
  /** Folders of other members' private projects, plus instances without a folder row. */
  hiddenCount: number;
  total: number;
}

export interface DeleteDevicesOptions {
  /**
   * The user confirmed that the device's project folders get unbound. Without
   * it a device that still has any is left in place and
   * {@link DeviceHasBoundDirectoriesError} is thrown.
   */
  unbindDirectories?: boolean;
}

/**
 * Delete the device rows matching `where`, together with the environment
 * instances built on them.
 *
 * `environment_instances.device_id` is `ON DELETE restrict` on purpose — the
 * schema wants instances unlinked explicitly, never dropped as a side effect —
 * so a device that ever had a project folder bound to it cannot be deleted on
 * its own: the statement fails with a foreign-key violation, which reaches the
 * user as an opaque "Internal server error (ref: db_…)". Removing a device is
 * that explicit unlink: an instance of a device is the folder on that machine,
 * and once the machine is gone nothing can run in it. Projects that picked one
 * as their default instance fall back to none, and the project's folder rows
 * keep their path with `device_id` nulled by their own `set null` key.
 *
 * Unbinding is never silent for a user-initiated removal: unless
 * `unbindDirectories` is set, a device with bound folders (an instance or a
 * project folder row) throws {@link DeviceHasBoundDirectoriesError} instead.
 *
 * Runs in one transaction so a failure leaves both the device and its
 * instances in place.
 */
export const deleteDevicesWhere = async (
  db: LobeChatDatabase,
  where: SQL | undefined,
  { unbindDirectories = false }: DeleteDevicesOptions = {},
): Promise<DeviceItem[]> =>
  db.transaction(async (tx) => {
    const targets = await tx.select({ id: devices.id }).from(devices).where(where).for('update');
    if (targets.length === 0) return [];

    const deviceIds = targets.map((t) => t.id);
    const instances = await tx
      .select({ id: environmentInstances.id })
      .from(environmentInstances)
      .where(inArray(environmentInstances.deviceId, deviceIds));

    if (!unbindDirectories) {
      const [folder] =
        instances.length > 0
          ? [instances[0]]
          : await tx
              .select({ id: projectWorkingDirectories.id })
              .from(projectWorkingDirectories)
              .where(inArray(projectWorkingDirectories.deviceId, deviceIds))
              .limit(1);
      if (folder) throw new DeviceHasBoundDirectoriesError();
    }

    if (instances.length > 0) {
      const instanceIds = instances.map((i) => i.id);
      await tx
        .update(projectEnvironments)
        .set({ defaultInstanceId: null, updatedAt: new Date() })
        .where(inArray(projectEnvironments.defaultInstanceId, instanceIds));
      await tx.delete(environmentInstances).where(inArray(environmentInstances.id, instanceIds));
    }

    return tx.delete(devices).where(inArray(devices.id, deviceIds)).returning();
  });

/**
 * Two distinct kinds of device live in this table, told apart by `workspace_id`:
 *
 * - **Personal devices** (`workspace_id IS NULL`): a user's own machine, keyed
 *   by `(userId, deviceId)`. The personal read/write path (`query` / `register`
 *   / `update` / `delete` / `findByDeviceId`) is scoped by `userId` and must
 *   stay that way — a user's machine belongs to them across all their
 *   workspaces.
 * - **Workspace devices** (`workspace_id = <ws>`): a machine enrolled into a
 *   workspace by an admin (e.g. a shared build server). Owned by the workspace,
 *   reachable by every member. `userId` records the enrolling admin. These are
 *   read via `queryWorkspaceDevices` / `findWorkspaceDeviceById` (scoped by
 *   `workspace_id`), never mixed into the personal `query`.
 *
 * `workspaceId` here is the caller's current workspace (for the workspace
 * reads); the personal path ignores it.
 */
export class DeviceModel {
  private userId: string;
  private db: LobeChatDatabase;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.db = db;
    this.workspaceId = workspaceId;
  }

  /**
   * Whether this workspace device is the enforced target of any fixed agent.
   * Returns only a boolean so device-management callers cannot infer private
   * agent metadata from the reference guard.
   */
  hasFixedAgentBinding = async (deviceId: string): Promise<boolean> => {
    if (!this.workspaceId) return false;

    const [row] = await this.db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.workspaceId, this.workspaceId),
          eq(agents.visibility, 'public'),
          sql`${agents.agencyConfig}->>'executionTargetSelectionPolicy' = 'fixed'`,
          sql`${agents.agencyConfig}->>'executionTarget' = 'device'`,
          sql`${agents.agencyConfig}->>'boundDeviceId' = ${deviceId}`,
        ),
      )
      .limit(1);

    return !!row;
  };

  /**
   * Auto-register from desktop/CLI. Upserts on the (userId, deviceId) unique
   * index. On conflict only the machine-reported fields + lastSeenAt are
   * refreshed — friendlyName / defaultCwd / workingDirs are user-owned and
   * must survive re-registration. A conflict with a managed cloud device
   * changes nothing and throws {@link ManagedDeviceRegistrationConflictError}.
   */
  register = async (params: RegisterDeviceParams) => {
    const now = new Date();
    const [result] = await this.db
      .insert(devices)
      .values({
        architecture: params.architecture,
        deviceId: params.deviceId,
        hostname: params.hostname,
        identitySource: params.identitySource,
        metadata: params.metadata,
        lastSeenAt: now,
        platform: params.platform,
        userId: this.userId,
      })
      .onConflictDoUpdate({
        set: {
          architecture: params.architecture,
          hostname: params.hostname,
          identitySource: params.identitySource,
          lastSeenAt: now,
          metadata: mergeReportedMetadata(params.metadata),
          platform: params.platform,
        },
        setWhere: notManagedRow,
        target: [devices.userId, devices.deviceId],
        targetWhere: sql`${devices.workspaceId} IS NULL`,
      })
      .returning();

    // No row back means the conflict update was skipped: the id is taken by a
    // managed cloud device.
    if (!result) throw new ManagedDeviceRegistrationConflictError(params.deviceId);

    return result;
  };

  /**
   * Enroll a machine as a WORKSPACE device (admin-driven). Upserts on
   * `(userId, deviceId)` like {@link register}, but stamps `workspace_id` so the
   * row belongs to the workspace and surfaces to all its members. `userId`
   * records the enrolling admin. Like {@link register}, a conflict with a
   * managed cloud device changes nothing and throws
   * {@link ManagedDeviceRegistrationConflictError}.
   */
  /**
   * Fail closed when `deviceId` collides with ANOTHER member's PRIVATE
   * enrollment: `deviceId` is CLIENT-SUPPLIED (explicit `--device-id`, stale
   * cache), so the server cannot verify it names this physical machine, and
   * treating the collision as "same machine" would let any member expose (or
   * otherwise mutate) a device its enroller deliberately kept private. The
   * genuine shared-box flow recovers by the enroller (or an owner) publishing
   * the device first.
   *
   * Called by {@link registerWorkspaceDevice} pre-upsert, and exposed
   * separately so flows with device-side effects (`shareDeviceToWorkspace`)
   * can check BEFORE the machine opens a workspace gateway connection.
   */
  assertNoCrossUserPrivateConflict = async (deviceId: string, workspaceId?: string) => {
    const wsId = workspaceId ?? this.workspaceId;
    if (!wsId) return;
    const conflicting = await this.db.query.devices.findFirst({
      where: and(eq(devices.workspaceId, wsId), eq(devices.deviceId, deviceId)),
    });
    if (conflicting && conflicting.userId !== this.userId && conflicting.visibility === 'private') {
      throw new WorkspaceDevicePrivateConflictError(deviceId);
    }
  };

  registerWorkspaceDevice = async (
    params: RegisterDeviceParams & {
      sharedFromDeviceId?: string;
      visibility?: DeviceVisibility;
      workspaceId: string;
    },
  ) => {
    await this.assertNoCrossUserPrivateConflict(params.deviceId, params.workspaceId);

    const now = new Date();
    const [result] = await this.db
      .insert(devices)
      .values({
        architecture: params.architecture,
        deviceId: params.deviceId,
        hostname: params.hostname,
        identitySource: params.identitySource,
        metadata: params.metadata,
        lastSeenAt: now,
        platform: params.platform,
        // Set for enrollments driven from the owner's personal device list —
        // links this workspace row back to its personal twin (see the schema
        // comment on `devices.sharedFromDeviceId`).
        sharedFromDeviceId: params.sharedFromDeviceId,
        userId: this.userId,
        // 'public' shares the device with the whole workspace; defaults to
        // 'private' (enroller-only) — see the schema comment on
        // `devices.visibility`.
        visibility: params.visibility ?? 'private',
        workspaceId: params.workspaceId,
      })
      // Dedupe on (workspaceId, deviceId): a machine enrolled into a workspace is
      // ONE device no matter which member (re-)runs the enrollment. `userId` and
      // `sharedFromDeviceId` are left untouched on conflict — the original
      // enroller keeps the enrollment. `visibility` on conflict:
      //   - an EXPLICIT `visibility: 'public'` (`lh connect --workspace --public`)
      //     always publishes — the caller just asked for it, silently keeping the
      //     row private would make the flag a no-op on re-enroll. Callers pass
      //     `visibility` only when the user chose explicitly, so a plain
      //     reconnect (undefined) still preserves the stored choice;
      //   - anything else preserves the stored choice. An explicit 'private'
      //     never demotes a published row here — pulling a shared device out of
      //     the pool must stay an explicit `setWorkspaceDeviceVisibility` call.
      // A DIFFERENT member colliding with an existing PRIVATE row never reaches
      // this upsert — the guard above fails closed (see
      // `WorkspaceDevicePrivateConflictError`); a cross-user collision with a
      // public row is the legit shared-infra flow and just refreshes liveness.
      // The partial unique index requires its predicate be repeated in
      // `targetWhere`.
      .onConflictDoUpdate({
        set: {
          architecture: params.architecture,
          hostname: params.hostname,
          identitySource: params.identitySource,
          lastSeenAt: now,
          metadata: mergeReportedMetadata(params.metadata),
          platform: params.platform,
          visibility: params.visibility === 'public' ? 'public' : sql`${devices.visibility}`,
        },
        setWhere: notManagedRow,
        target: [devices.workspaceId, devices.deviceId],
        targetWhere: sql`${devices.workspaceId} IS NOT NULL`,
      })
      .returning();

    // Skipped conflict update: the id is taken by a managed cloud device.
    if (!result) throw new ManagedDeviceRegistrationConflictError(params.deviceId);

    return result;
  };

  query = async (): Promise<DeviceItem[]> => {
    return this.db.query.devices.findMany({
      orderBy: [desc(devices.lastSeenAt)],
      where: eq(devices.userId, this.userId),
    });
  };

  /** The caller's PERSONAL devices only (excludes any workspace-enrolled rows). */
  queryPersonal = async (): Promise<DeviceItem[]> => {
    return this.db.query.devices.findMany({
      orderBy: [desc(devices.lastSeenAt)],
      where: and(eq(devices.userId, this.userId), isNull(devices.workspaceId)),
    });
  };

  /**
   * Devices of the current workspace VISIBLE to the caller: every public device
   * plus the caller's own private enrollments. Other members' private devices
   * are excluded at the SQL level (`buildWorkspaceWhere`) so no read path — the
   * settings list, the run-device picker, the CLI, the device tool — can leak
   * them.
   */
  queryWorkspaceDevices = async (): Promise<DeviceItem[]> => {
    if (!this.workspaceId) return [];
    return this.db.query.devices.findMany({
      orderBy: [desc(devices.lastSeenAt)],
      where: buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, devices),
    });
  };

  /**
   * DeviceIds of workspace devices HIDDEN from the caller (other members'
   * private enrollments). Read paths that merge the DB rows with the live
   * gateway pool need this to drop those devices from the "online but not
   * registered" fallback — the gateway pool is per-workspace and doesn't know
   * about visibility, so without this exclusion a private device would resurface
   * as a transient online entry.
   */
  queryWorkspaceHiddenDeviceIds = async (): Promise<string[]> => {
    if (!this.workspaceId) return [];
    const rows = await this.db
      .select({ deviceId: devices.deviceId })
      .from(devices)
      .where(
        and(
          eq(devices.workspaceId, this.workspaceId),
          eq(devices.visibility, 'private'),
          ne(devices.userId, this.userId),
        ),
      );
    return rows.map((r) => r.deviceId);
  };

  /**
   * A single workspace device by id, scoped to the current workspace and the
   * caller's visibility — another member's private device resolves to
   * `undefined`, exactly like a device that doesn't exist, so every write path
   * gated on this lookup fails closed with NOT_FOUND.
   */
  findWorkspaceDeviceById = async (deviceId: string) => {
    if (!this.workspaceId) return undefined;
    return this.db.query.devices.findFirst({
      where: and(
        eq(devices.deviceId, deviceId),
        buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, devices),
      ),
    });
  };

  /**
   * Stamp `lastSeenAt` on rows the device gateway currently reports online.
   *
   * Registration stamps the column once per connect, so a device holding one
   * session for weeks would otherwise go offline showing the time it last
   * registered. Writes only rows the caller can read (its personal rows, or
   * visible rows of the current workspace) and never moves the stamp back.
   * `updatedAt` stays as it is: liveness is not an edit of the row.
   *
   * Only rows whose stored stamp is still older than `staleBefore` (at most
   * `seenAt`) are written. The check sits in the UPDATE itself, so concurrent
   * reads that all saw the same stale snapshot write the row once, not once each.
   */
  markSeen = async (rowIds: string[], seenAt: Date, staleBefore: Date): Promise<void> => {
    if (rowIds.length === 0) return;

    const personal = and(eq(devices.userId, this.userId), isNull(devices.workspaceId));
    const readable = this.workspaceId
      ? or(
          personal,
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, devices),
        )
      : personal;

    await this.db
      .update(devices)
      .set({ lastSeenAt: seenAt, updatedAt: sql`${devices.updatedAt}` })
      .where(and(inArray(devices.id, rowIds), lt(devices.lastSeenAt, staleBefore), readable));
  };

  findByDeviceId = async (deviceId: string) => {
    return this.db.query.devices.findFirst({
      where: and(eq(devices.userId, this.userId), eq(devices.deviceId, deviceId)),
    });
  };

  /**
   * The caller's PERSONAL row for a deviceId. Unlike `findByDeviceId`, never
   * resolves to a workspace enrollment of the same machine, which may share the
   * deviceId (the personal and workspace unique indexes are partial).
   */
  findPersonalByDeviceId = async (deviceId: string) => {
    return this.db.query.devices.findFirst({
      where: and(
        eq(devices.userId, this.userId),
        eq(devices.deviceId, deviceId),
        isNull(devices.workspaceId),
      ),
    });
  };

  /**
   * The managed cloud device a managed device token names: with a workspace,
   * that workspace's row whoever enrolled it; without one, the user's
   * personal row. Not a visibility check (a private workspace device resolves
   * too), so call it only for a device that proved itself with its own token.
   */
  findManagedDevice = async (deviceId: string) => {
    return this.db.query.devices.findFirst({
      where: and(
        eq(devices.deviceId, deviceId),
        eq(devices.identitySource, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE),
        this.workspaceId
          ? eq(devices.workspaceId, this.workspaceId)
          : and(eq(devices.userId, this.userId), isNull(devices.workspaceId)),
      ),
    });
  };

  update = async (deviceId: string, value: UpdateDeviceParams) => {
    return this.db
      .update(devices)
      .set({ ...value, updatedAt: new Date() })
      .where(and(eq(devices.userId, this.userId), eq(devices.deviceId, deviceId)));
  };

  updateDeviceInfo = async (
    deviceId: string,
    value: Pick<RegisterDeviceParams, 'architecture' | 'hostname' | 'metadata' | 'platform'>,
  ) => {
    const [device] = await this.db
      .update(devices)
      .set({ ...value, updatedAt: new Date() })
      .where(
        and(
          eq(devices.userId, this.userId),
          eq(devices.deviceId, deviceId),
          isNull(devices.workspaceId),
          notManagedRow,
        ),
      )
      .returning();
    return device;
  };

  /**
   * Remove a PERSONAL device. Workspace devices the user enrolled keep their
   * rows; they go through `deleteWorkspaceDevice`. Returns the removed rows.
   */
  delete = async (deviceId: string, options?: DeleteDevicesOptions): Promise<DeviceItem[]> =>
    deleteDevicesWhere(this.db, this.personalDeviceWhere(deviceId), options);

  private personalDeviceWhere = (deviceId: string) =>
    and(
      eq(devices.userId, this.userId),
      eq(devices.deviceId, deviceId),
      isNull(devices.workspaceId),
    );

  /**
   * Project folders bound to one device, for the removal confirmation: removing
   * the device unbinds all of them. `scope` picks the personal row
   * (`userId`-scoped) or the current workspace's row, matching the two remove
   * paths.
   *
   * A folder of a private project the caller does not own is counted in
   * `hiddenCount` without its project name or path, so the confirmation does
   * not reveal private projects of other members.
   */
  listBoundDirectories = async (
    deviceId: string,
    scope: 'personal' | 'workspace',
  ): Promise<BoundDirectoriesSummary> => {
    const empty: BoundDirectoriesSummary = { directories: [], hiddenCount: 0, total: 0 };
    if (scope === 'workspace' && !this.workspaceId) return empty;
    const where =
      scope === 'workspace'
        ? and(eq(devices.workspaceId, this.workspaceId!), eq(devices.deviceId, deviceId))
        : this.personalDeviceWhere(deviceId);
    const [device] = await this.db.select({ id: devices.id }).from(devices).where(where).limit(1);
    if (!device) return empty;

    const rows = await this.db
      .select({
        name: projectWorkingDirectories.name,
        path: projectWorkingDirectories.path,
        projectId: projects.id,
        projectName: projects.name,
        projectOwnerId: projects.userId,
        projectVisibility: projects.visibility,
      })
      .from(projectWorkingDirectories)
      .innerJoin(projects, eq(projects.id, projectWorkingDirectories.projectId))
      .where(eq(projectWorkingDirectories.deviceId, device.id))
      .orderBy(projects.name, projectWorkingDirectories.path);

    // An instance can outlive its folder row (the folder was unbound in the
    // project but the instance kept); it still gets unbound, so count it.
    const [orphans] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(environmentInstances)
      .where(
        and(
          eq(environmentInstances.deviceId, device.id),
          sql`NOT EXISTS (SELECT 1 FROM ${projectWorkingDirectories} WHERE ${projectWorkingDirectories.deviceId} = ${environmentInstances.deviceId} AND ${projectWorkingDirectories.path} = ${environmentInstances.workingDirectory})`,
        ),
      );

    const directories: BoundDirectory[] = [];
    let hiddenCount = orphans?.count ?? 0;
    for (const row of rows) {
      if (row.projectVisibility === 'private' && row.projectOwnerId !== this.userId) {
        hiddenCount += 1;
        continue;
      }
      directories.push({
        name: row.name,
        path: row.path,
        projectId: row.projectId,
        projectName: row.projectName,
      });
    }
    return { directories, hiddenCount, total: directories.length + hiddenCount };
  };

  /**
   * Update a WORKSPACE device's user-editable fields, scoped by `workspace_id`
   * (not the enrolling user's `userId`), so any authorized caller can manage
   * any device in the pool. Permission (workspace owner, or the enroller acting
   * on their own device) is enforced at the router via `canEditWorkspaceDevice`.
   */
  updateWorkspaceDevice = async (deviceId: string, value: UpdateDeviceParams) => {
    if (!this.workspaceId) return;
    return this.db
      .update(devices)
      .set({ ...value, updatedAt: new Date() })
      .where(and(eq(devices.workspaceId, this.workspaceId), eq(devices.deviceId, deviceId)));
  };

  /**
   * Read-modify-write a WORKSPACE device's `workingDirs` under a row lock, so
   * concurrent members adding or removing one directory each cannot overwrite
   * the other's change with a stale client snapshot. Returns the stored list,
   * or `undefined` when the device is not in the current workspace.
   */
  mutateWorkspaceDeviceWorkingDirs = async (
    deviceId: string,
    mutate: (current: WorkingDirEntry[]) => WorkingDirEntry[],
  ): Promise<WorkingDirEntry[] | undefined> => {
    if (!this.workspaceId) return undefined;
    return this.mutateWorkingDirsWhere(
      and(eq(devices.workspaceId, this.workspaceId), eq(devices.deviceId, deviceId)),
      mutate,
    );
  };

  /**
   * Read-modify-write the caller's PERSONAL device `workingDirs` under a row
   * lock, so a picker save landing meanwhile is not overwritten by a stale
   * snapshot. Returns the stored list, or `undefined` when the caller has no
   * personal row for the deviceId.
   */
  mutatePersonalDeviceWorkingDirs = async (
    deviceId: string,
    mutate: (current: WorkingDirEntry[]) => WorkingDirEntry[],
  ): Promise<WorkingDirEntry[] | undefined> =>
    this.mutateWorkingDirsWhere(
      and(
        eq(devices.userId, this.userId),
        eq(devices.deviceId, deviceId),
        isNull(devices.workspaceId),
      ),
      mutate,
    );

  private mutateWorkingDirsWhere = async (
    where: SQL | undefined,
    mutate: (current: WorkingDirEntry[]) => WorkingDirEntry[],
  ): Promise<WorkingDirEntry[] | undefined> =>
    this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ workingDirs: devices.workingDirs })
        .from(devices)
        .where(where)
        .for('update');
      if (!row) return undefined;

      const next = mutate(row.workingDirs ?? []);
      await tx.update(devices).set({ updatedAt: new Date(), workingDirs: next }).where(where);
      return next;
    });

  /**
   * Remove a WORKSPACE device, scoped by `workspace_id`. Permission
   * (workspace owner, or the enroller acting on their own device) is enforced
   * at the router via `canEditWorkspaceDevice`. Returns the removed rows, or
   * `undefined` without a current workspace.
   */
  deleteWorkspaceDevice = async (
    deviceId: string,
    options?: DeleteDevicesOptions,
  ): Promise<DeviceItem[] | undefined> => {
    if (!this.workspaceId) return;
    return deleteDevicesWhere(
      this.db,
      and(eq(devices.workspaceId, this.workspaceId), eq(devices.deviceId, deviceId)),
      options,
    );
  };

  /**
   * Publish a private workspace device to the shared pool, or pull a public one
   * back to private. Uses UPDATE … RETURNING (mirrors `AgentModel.setVisibility`)
   * because after a demotion the row may no longer match the caller-visible
   * predicate, so a read-back would return nothing. Authorization (enroller, or
   * workspace owner for visible devices) is enforced at the router.
   */
  setWorkspaceDeviceVisibility = async (deviceId: string, visibility: DeviceVisibility) => {
    if (!this.workspaceId) return undefined;
    const [row] = await this.db
      .update(devices)
      .set({ updatedAt: new Date(), visibility })
      .where(and(eq(devices.workspaceId, this.workspaceId), eq(devices.deviceId, deviceId)))
      .returning();
    return row;
  };

  /**
   * Overwrite an EXISTING workspace enrollment from an explicit, confirmed
   * share: apply the sharer's requested visibility and link the row back to
   * their personal device (`sharedFromDeviceId`) so the personal list can
   * render and revoke the share. Unlike `registerWorkspaceDevice`'s upsert —
   * which deliberately preserves visibility on conflict — this is only called
   * after the user has confirmed the overwrite. Permission (enroller or
   * workspace owner) is enforced at the router via `canEditWorkspaceDevice`.
   *
   * A confirmed overwrite transfers the row to the sharer (`userId`): the
   * workspace row is now a twin of the sharer's personal device, so share
   * listing (`querySharedWorkspaceDevices`), the personal revoke UI, and the
   * member-departure cleanup must all follow the sharer, not the original
   * enroller.
   */
  overwriteSharedWorkspaceDevice = async (
    deviceId: string,
    params: { sharedFromDeviceId: string; visibility: DeviceVisibility },
  ) => {
    if (!this.workspaceId) return undefined;
    const now = new Date();
    const [row] = await this.db
      .update(devices)
      .set({
        lastSeenAt: now,
        sharedFromDeviceId: params.sharedFromDeviceId,
        updatedAt: now,
        userId: this.userId,
        visibility: params.visibility,
      })
      .where(
        and(
          eq(devices.workspaceId, this.workspaceId),
          eq(devices.deviceId, deviceId),
          notManagedRow,
        ),
      )
      .returning();
    return row;
  };

  /**
   * The caller's workspace enrollments that were shared from one of their
   * PERSONAL devices, across EVERY workspace (deliberately not scoped to
   * `this.workspaceId` — the personal device list renders the full share map
   * for each machine). Joined with the workspace name so the UI can label each
   * share without a second lookup.
   */
  querySharedWorkspaceDevices = async () => {
    return this.db
      .select({
        deviceId: devices.deviceId,
        sharedFromDeviceId: devices.sharedFromDeviceId,
        visibility: devices.visibility,
        workspaceId: devices.workspaceId,
        workspaceName: workspaces.name,
      })
      .from(devices)
      .innerJoin(workspaces, eq(devices.workspaceId, workspaces.id))
      .where(and(eq(devices.userId, this.userId), isNotNull(devices.sharedFromDeviceId)));
  };
}
