import { randomBytes } from 'node:crypto';

import type { DeviceOwnerType } from '@lobechat/types';
import { isHiddenBrainDevice, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import type { DeviceItem, DeviceWorkspaceBindingItem } from '../schemas';
import {
  channelMemberGrants,
  deviceExecGrants,
  devices,
  deviceWorkspaceBindings,
} from '../schemas';
import type { LobeChatDatabase } from '../type';

export type DeviceBindingVisibility = 'private' | 'public';

export class WorkspaceOwnedDeviceExportError extends Error {
  constructor(deviceId: string) {
    super(
      `Workspace-owned device "${deviceId}" is locked to its owning workspace and cannot be bound to another workspace.`,
    );
    this.name = 'WorkspaceOwnedDeviceExportError';
  }
}

export class HiddenBrainBindingError extends Error {
  constructor(deviceId: string) {
    super(`Hidden platform-managed Brain device "${deviceId}" cannot be bound to a workspace.`);
    this.name = 'HiddenBrainBindingError';
  }
}

export interface BindDeviceToWorkspaceParams {
  deviceUuid: string;
  displayName?: string | null;
  grantedBy: string;
  legacyDeviceId?: string | null;
  visibility?: DeviceBindingVisibility;
  workspaceId: string;
}

export interface BoundWorkspaceDeviceRow {
  binding: DeviceWorkspaceBindingItem;
  device: DeviceItem;
}

const nextRevision = () => randomBytes(16).toString('hex');

/** Resolve a device row's effective asset owner during Phase 1 rollout. */
export const resolveDeviceOwner = (
  device: Pick<DeviceItem, 'identitySource' | 'ownerId' | 'ownerType' | 'userId' | 'workspaceId'>,
): { ownerId: string; ownerType: DeviceOwnerType } => {
  if (device.ownerId) {
    return { ownerId: device.ownerId, ownerType: device.ownerType };
  }
  if (device.workspaceId && device.identitySource === MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE) {
    return { ownerId: device.workspaceId, ownerType: 'workspace' };
  }
  return { ownerId: device.userId, ownerType: 'user' };
};

/**
 * Manages space-level authorization bindings (`device_workspace_bindings`)
 * connecting canonical `devices` rows into workspaces.
 */
export class DeviceWorkspaceBindingModel {
  constructor(private readonly db: LobeChatDatabase) {}

  /**
   * Bind a canonical device into `workspaceId` (or update its active binding).
   * Enforces two structural invariants:
   * - Hidden coding-plan Brain devices are never bindable.
   * - Workspace-owned devices are locked strictly inside their owning workspace.
   */
  upsertBinding = async (
    params: BindDeviceToWorkspaceParams,
  ): Promise<DeviceWorkspaceBindingItem> => {
    const [device] = await this.db
      .select()
      .from(devices)
      .where(eq(devices.id, params.deviceUuid))
      .limit(1);

    if (!device) {
      throw new Error(`Canonical device not found: ${params.deviceUuid}`);
    }
    if (isHiddenBrainDevice(device)) {
      throw new HiddenBrainBindingError(device.deviceId);
    }

    const owner = resolveDeviceOwner(device);
    if (owner.ownerType === 'workspace' && owner.ownerId !== params.workspaceId) {
      throw new WorkspaceOwnedDeviceExportError(device.deviceId);
    }

    const now = new Date();
    const revision = nextRevision();
    const [row] = await this.db
      .insert(deviceWorkspaceBindings)
      .values({
        deviceUuid: params.deviceUuid,
        displayName: params.displayName ?? null,
        grantedBy: params.grantedBy,
        legacyDeviceId: params.legacyDeviceId ?? null,
        revision,
        visibility: params.visibility ?? 'private',
        workspaceId: params.workspaceId,
      })
      .onConflictDoUpdate({
        set: {
          ...(params.displayName !== undefined && { displayName: params.displayName }),
          ...(params.legacyDeviceId !== undefined && { legacyDeviceId: params.legacyDeviceId }),
          ...(params.visibility !== undefined && { visibility: params.visibility }),
          revision,
          updatedAt: now,
        },
        target: [deviceWorkspaceBindings.deviceUuid, deviceWorkspaceBindings.workspaceId],
        targetWhere: isNull(deviceWorkspaceBindings.revokedAt),
      })
      .returning();

    return row;
  };

  /** Update visibility and/or display name on an active binding, rotating `revision`. */
  updatePolicy = async (
    bindingId: string,
    patch: {
      displayName?: string | null;
      visibility?: DeviceBindingVisibility;
    },
  ): Promise<DeviceWorkspaceBindingItem | undefined> => {
    const [row] = await this.db
      .update(deviceWorkspaceBindings)
      .set({
        ...(patch.displayName !== undefined && { displayName: patch.displayName }),
        ...(patch.visibility !== undefined && { visibility: patch.visibility }),
        revision: nextRevision(),
        updatedAt: new Date(),
      })
      .where(
        and(eq(deviceWorkspaceBindings.id, bindingId), isNull(deviceWorkspaceBindings.revokedAt)),
      )
      .returning();

    return row;
  };

  /** Soft-revoke a binding and rotate its revision so active terminal grants invalidate immediately. */
  revokeById = async (
    bindingId: string,
    revokedBy: string,
  ): Promise<DeviceWorkspaceBindingItem | undefined> => {
    const now = new Date();
    const [row] = await this.db
      .update(deviceWorkspaceBindings)
      .set({
        revision: nextRevision(),
        revokedAt: now,
        revokedBy,
        updatedAt: now,
      })
      .where(
        and(eq(deviceWorkspaceBindings.id, bindingId), isNull(deviceWorkspaceBindings.revokedAt)),
      )
      .returning();

    return row;
  };

  /**
   * Revoke all active bindings in `workspaceId` granted by `userId` for devices
   * that are user-owned or private. Workspace-owned public devices survive a
   * member's departure untouched.
   */
  revokeMemberOwnedBindings = async (
    workspaceId: string,
    userId: string,
    revokedBy = userId,
  ): Promise<DeviceWorkspaceBindingItem[]> => {
    const candidateRows = await this.db
      .select({
        bindingId: deviceWorkspaceBindings.id,
        device: devices,
        visibility: deviceWorkspaceBindings.visibility,
      })
      .from(deviceWorkspaceBindings)
      .innerJoin(devices, eq(devices.id, deviceWorkspaceBindings.deviceUuid))
      .where(
        and(
          eq(deviceWorkspaceBindings.workspaceId, workspaceId),
          eq(deviceWorkspaceBindings.grantedBy, userId),
          isNull(deviceWorkspaceBindings.revokedAt),
        ),
      );

    const toRevokeIds = candidateRows
      .filter(({ device, visibility }) => {
        const owner = resolveDeviceOwner(device);
        return owner.ownerType === 'user' || visibility === 'private';
      })
      .map(({ bindingId }) => bindingId);

    if (toRevokeIds.length === 0) return [];

    const now = new Date();
    return this.db
      .update(deviceWorkspaceBindings)
      .set({
        revision: nextRevision(),
        revokedAt: now,
        revokedBy,
        updatedAt: now,
      })
      .where(
        and(
          inArray(deviceWorkspaceBindings.id, toRevokeIds),
          isNull(deviceWorkspaceBindings.revokedAt),
        ),
      )
      .returning();
  };

  /** List all active workspace bindings for a single canonical device. */
  listForDevice = async (deviceUuid: string): Promise<DeviceWorkspaceBindingItem[]> =>
    this.db
      .select()
      .from(deviceWorkspaceBindings)
      .where(
        and(
          eq(deviceWorkspaceBindings.deviceUuid, deviceUuid),
          isNull(deviceWorkspaceBindings.revokedAt),
        ),
      )
      .orderBy(desc(deviceWorkspaceBindings.createdAt));

  /**
   * List active devices visible to `viewerUserId` in `workspaceId` (all public
   * bindings plus the viewer's own private bindings), excluding hidden Brain nodes.
   */
  listVisibleInWorkspace = async (
    workspaceId: string,
    viewerUserId: string,
  ): Promise<BoundWorkspaceDeviceRow[]> => {
    const rows = await this.db
      .select({ binding: deviceWorkspaceBindings, device: devices })
      .from(deviceWorkspaceBindings)
      .innerJoin(devices, eq(devices.id, deviceWorkspaceBindings.deviceUuid))
      .where(
        and(
          eq(deviceWorkspaceBindings.workspaceId, workspaceId),
          isNull(deviceWorkspaceBindings.revokedAt),
          or(
            eq(deviceWorkspaceBindings.visibility, 'public'),
            eq(deviceWorkspaceBindings.grantedBy, viewerUserId),
          ),
        ),
      )
      .orderBy(desc(devices.lastSeenAt));

    return rows.filter(({ device }) => !isHiddenBrainDevice(device));
  };

  /**
   * Resolve an active workspace binding by EITHER the canonical `devices.device_id`
   * OR the historical `device_workspace_bindings.legacy_device_id`.
   */
  findActiveInWorkspace = async (
    workspaceId: string,
    rawDeviceId: string,
  ): Promise<BoundWorkspaceDeviceRow | undefined> => {
    const [row] = await this.db
      .select({ binding: deviceWorkspaceBindings, device: devices })
      .from(deviceWorkspaceBindings)
      .innerJoin(devices, eq(devices.id, deviceWorkspaceBindings.deviceUuid))
      .where(
        and(
          eq(deviceWorkspaceBindings.workspaceId, workspaceId),
          isNull(deviceWorkspaceBindings.revokedAt),
          or(
            eq(devices.deviceId, rawDeviceId),
            eq(deviceWorkspaceBindings.legacyDeviceId, rawDeviceId),
          ),
        ),
      )
      .limit(1);

    return row;
  };
}

/**
 * Idempotent reconciliation routine mirroring migration 0266's backfill SQL.
 * Useful for operational reconciliation jobs and integration tests.
 */
export const backfillDeviceAuthBindings = async (db: LobeChatDatabase): Promise<void> => {
  await db.execute(sql`
    UPDATE "devices"
    SET
      "owner_type" = CASE
        WHEN "workspace_id" IS NOT NULL AND "identity_source" = 'managed-cloud-device' THEN 'workspace'
        ELSE 'user'
      END,
      "owner_id" = CASE
        WHEN "workspace_id" IS NOT NULL AND "identity_source" = 'managed-cloud-device' THEN "workspace_id"
        ELSE "user_id"
      END
    WHERE "owner_id" IS NULL
  `);

  await db.execute(sql`
    UPDATE "devices" AS shadow
    SET "canonical_device_uuid" = personal."id"
    FROM "devices" AS personal
    WHERE shadow."workspace_id" IS NOT NULL
      AND shadow."shared_from_device_id" IS NOT NULL
      AND shadow."canonical_device_uuid" IS NULL
      AND personal."workspace_id" IS NULL
      AND personal."user_id" = shadow."user_id"
      AND personal."device_id" = shadow."shared_from_device_id"
  `);

  // Merge any working_dirs configured only on historical shared shadow rows into
  // the canonical personal device row so switching workspaces never loses directories.
  await db.execute(sql`
    WITH missing_dirs AS (
      SELECT
        personal."id" AS personal_id,
        jsonb_agg(entry) AS extra_dirs
      FROM "devices" AS shadow
      INNER JOIN "devices" AS personal
        ON personal."id" = shadow."canonical_device_uuid"
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(shadow."working_dirs", '[]'::jsonb)) AS entry
      WHERE shadow."canonical_device_uuid" IS NOT NULL
        AND COALESCE(entry->>'path', '') <> ''
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(personal."working_dirs", '[]'::jsonb)) AS p_entry
          WHERE p_entry->>'path' = entry->>'path'
        )
      GROUP BY personal."id"
    ),
    deduped AS (
      SELECT
        personal_id,
        (
          SELECT jsonb_agg(e)
          FROM (
            SELECT DISTINCT ON (elem->>'path') elem AS e
            FROM jsonb_array_elements(extra_dirs) AS elem
          ) AS distinct_entries
        ) AS merged_extra
      FROM missing_dirs
    )
    UPDATE "devices" AS p
    SET "working_dirs" = COALESCE(p."working_dirs", '[]'::jsonb) || d.merged_extra
    FROM deduped AS d
    WHERE p."id" = d.personal_id
      AND d.merged_extra IS NOT NULL
  `);

  await db.execute(sql`
    INSERT INTO "device_workspace_bindings" (
      "device_uuid",
      "workspace_id",
      "visibility",
      "granted_by",
      "display_name",
      "legacy_device_id",
      "revision"
    )
    SELECT
      COALESCE(d."canonical_device_uuid", d."id") AS "device_uuid",
      d."workspace_id",
      d."visibility",
      d."user_id" AS "granted_by",
      d."friendly_name" AS "display_name",
      d."device_id" AS "legacy_device_id",
      md5(gen_random_uuid()::text) AS "revision"
    FROM "devices" AS d
    WHERE d."workspace_id" IS NOT NULL
      AND NOT (
        d."identity_source" = 'managed-cloud-device'
        AND COALESCE(d."metadata"->>'role', '') = 'coding-plan-brain'
      )
      AND NOT EXISTS (
        SELECT 1 FROM "device_workspace_bindings" AS b
        WHERE b."workspace_id" = d."workspace_id"
          AND (
            b."device_uuid" = COALESCE(d."canonical_device_uuid", d."id")
            OR b."legacy_device_id" = d."device_id"
          )
      )
    ON CONFLICT DO NOTHING
  `);

  await db.execute(sql`
    UPDATE ${deviceExecGrants} AS g
    SET "device_uuid" = COALESCE(d."canonical_device_uuid", d."id")
    FROM ${devices} AS d
    WHERE g."device_uuid" IS NULL
      AND d."workspace_id" = g."workspace_id"
      AND d."device_id" = g."device_id"
  `);

  await db.execute(sql`
    UPDATE ${channelMemberGrants} AS g
    SET "device_uuid" = COALESCE(d."canonical_device_uuid", d."id")
    FROM "channels" AS c, ${devices} AS d
    WHERE g."device_uuid" IS NULL
      AND c."id" = g."channel_id"
      AND d."device_id" = g."device_id"
      AND (
        (d."workspace_id" IS NULL AND d."user_id" = g."device_owner_id")
        OR (c."workspace_id" IS NOT NULL AND d."workspace_id" = c."workspace_id")
      )
  `);
};
