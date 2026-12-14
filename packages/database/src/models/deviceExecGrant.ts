import { and, desc, eq, gt, inArray } from 'drizzle-orm';

import type { DeviceExecGrantItem } from '../schemas';
import { deviceExecGrants, devices } from '../schemas';
import type { LobeChatDatabase } from '../type';

export type ExecGrantSubjectType = 'user' | 'agent';

export const EXEC_GRANT_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const EXEC_GRANT_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Per-subject exec authorization on a workspace device. Narrowing only: the
 * caller must already pass the device operate check — this model never decides
 * device visibility. Bound to `devices.id`, so reconnecting changes nothing.
 */
export class DeviceExecGrantModel {
  constructor(
    private db: LobeChatDatabase,
    private workspaceId: string,
  ) {}

  /** The device row's primary key for a client-visible `deviceId`, or undefined. */
  private resolveDeviceRowId = async (deviceId: string) => {
    const [row] = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.workspaceId, this.workspaceId), eq(devices.deviceId, deviceId)))
      .limit(1);
    return row?.id;
  };

  /**
   * Grant `subject` exec on `deviceId` until `now + ttlMs` (default 7d, capped
   * at 30d). Re-granting replaces an existing active grant (never extends it
   * silently): the old row is revoked first.
   */
  create = async (params: {
    deviceId: string;
    grantedBy: string;
    subjectId: string;
    subjectType: ExecGrantSubjectType;
    ttlMs?: number;
  }): Promise<DeviceExecGrantItem | undefined> => {
    const deviceRowId = await this.resolveDeviceRowId(params.deviceId);
    if (!deviceRowId) return undefined;

    const ttl = Math.min(params.ttlMs ?? EXEC_GRANT_DEFAULT_TTL_MS, EXEC_GRANT_MAX_TTL_MS);
    if (!(ttl > 0)) throw new RangeError('Grant lifetime must be positive.');
    const now = new Date();

    return this.db.transaction(async (tx) => {
      await tx
        .update(deviceExecGrants)
        .set({
          revokeReason: 'replaced',
          revokedAt: now,
          revokedBy: params.grantedBy,
          status: 'revoked',
        })
        .where(
          and(
            eq(deviceExecGrants.workspaceId, this.workspaceId),
            eq(deviceExecGrants.deviceId, deviceRowId),
            eq(deviceExecGrants.subjectType, params.subjectType),
            eq(deviceExecGrants.subjectId, params.subjectId),
            eq(deviceExecGrants.status, 'active'),
          ),
        );
      const [row] = await tx
        .insert(deviceExecGrants)
        .values({
          deviceId: deviceRowId,
          expiresAt: new Date(now.getTime() + ttl),
          grantedBy: params.grantedBy,
          subjectId: params.subjectId,
          subjectType: params.subjectType,
          workspaceId: this.workspaceId,
        })
        .returning();
      return row;
    });
  };

  /** The active, unexpired grant of `subject` on `deviceId`, if any. */
  findActive = async (params: {
    deviceId: string;
    subjectId: string;
    subjectType: ExecGrantSubjectType;
  }): Promise<DeviceExecGrantItem | undefined> => {
    const deviceRowId = await this.resolveDeviceRowId(params.deviceId);
    if (!deviceRowId) return undefined;
    const [row] = await this.db
      .select()
      .from(deviceExecGrants)
      .where(
        and(
          eq(deviceExecGrants.workspaceId, this.workspaceId),
          eq(deviceExecGrants.deviceId, deviceRowId),
          eq(deviceExecGrants.subjectType, params.subjectType),
          eq(deviceExecGrants.subjectId, params.subjectId),
          eq(deviceExecGrants.status, 'active'),
          gt(deviceExecGrants.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return row;
  };

  list = async (params: { includeInactive?: boolean } = {}) => {
    const rows = await this.db
      .select({ deviceId: devices.deviceId, grant: deviceExecGrants })
      .from(deviceExecGrants)
      .innerJoin(devices, eq(devices.id, deviceExecGrants.deviceId))
      .where(
        and(
          eq(deviceExecGrants.workspaceId, this.workspaceId),
          params.includeInactive
            ? undefined
            : and(
                eq(deviceExecGrants.status, 'active'),
                gt(deviceExecGrants.expiresAt, new Date()),
              ),
        ),
      )
      .orderBy(desc(deviceExecGrants.grantedAt));
    return rows.map((r) => ({ ...r.grant, clientDeviceId: r.deviceId }));
  };

  revoke = async (id: string, revokedBy: string, reason?: string) => {
    const [row] = await this.db
      .update(deviceExecGrants)
      .set({
        revokeReason: reason ?? null,
        revokedAt: new Date(),
        revokedBy,
        status: 'revoked',
      })
      .where(
        and(
          eq(deviceExecGrants.id, id),
          eq(deviceExecGrants.workspaceId, this.workspaceId),
          eq(deviceExecGrants.status, 'active'),
        ),
      )
      .returning();
    return row;
  };

  /** Cascade: a member left the workspace, or a device went away. */
  revokeForSubject = async (
    subjectType: ExecGrantSubjectType,
    subjectIds: string[],
    revokedBy: string,
    reason: string,
  ) => {
    if (subjectIds.length === 0) return 0;
    const rows = await this.db
      .update(deviceExecGrants)
      .set({ revokeReason: reason, revokedAt: new Date(), revokedBy, status: 'revoked' })
      .where(
        and(
          eq(deviceExecGrants.workspaceId, this.workspaceId),
          eq(deviceExecGrants.subjectType, subjectType),
          inArray(deviceExecGrants.subjectId, subjectIds),
          eq(deviceExecGrants.status, 'active'),
        ),
      )
      .returning({ id: deviceExecGrants.id });
    return rows.length;
  };

  revokeForDevice = async (deviceId: string, revokedBy: string, reason: string) => {
    const deviceRowId = await this.resolveDeviceRowId(deviceId);
    if (!deviceRowId) return 0;
    const rows = await this.db
      .update(deviceExecGrants)
      .set({ revokeReason: reason, revokedAt: new Date(), revokedBy, status: 'revoked' })
      .where(
        and(eq(deviceExecGrants.deviceId, deviceRowId), eq(deviceExecGrants.status, 'active')),
      )
      .returning({ id: deviceExecGrants.id });
    return rows.length;
  };

  touch = async (id: string) => {
    await this.db
      .update(deviceExecGrants)
      .set({ lastUsedAt: new Date() })
      .where(eq(deviceExecGrants.id, id));
  };
}

