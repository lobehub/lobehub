import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { DeviceExecGrantItem } from '../schemas';
import { deviceExecGrants, devices, users } from '../schemas';
import type { LobeChatDatabase } from '../type';

/** An active grant with the device it is on and the people it names, for a cross-device list. */
export interface DeviceExecGrantWithContext {
  createdAt: Date;
  device: {
    enrollerUserId: string;
    friendlyName: string | null;
    hostname: string | null;
    visibility: 'private' | 'public';
  };
  deviceId: string;
  expiresAt: Date | null;
  grantedBy: {
    avatar: string | null;
    fullName: string | null;
    id: string;
    username: string | null;
  };
  grantee: { avatar: string | null; fullName: string | null; id: string; username: string | null };
  id: string;
  lastUsedAt: Date | null;
  note: string | null;
}

export interface GrantDeviceExecParams {
  deviceId: string;
  /** Absent = no expiry. */
  expiresAt?: Date | null;
  grantedBy: string;
  granteeId: string;
  /** Why the grant was given; shown when listing grants. */
  note?: string | null;
}

/** Grants to run commands on workspace devices; every query is scoped to one workspace. */
export class DeviceExecGrantModel {
  constructor(
    private db: LobeChatDatabase,
    private workspaceId: string,
  ) {}

  private active(now: Date) {
    return and(
      eq(deviceExecGrants.workspaceId, this.workspaceId),
      isNull(deviceExecGrants.revokedAt),
      or(isNull(deviceExecGrants.expiresAt), gt(deviceExecGrants.expiresAt, now)),
    );
  }

  /**
   * Grant `granteeId` exec on a device. A member holds one active grant per
   * device: granting again replaces the earlier one, so the new expiry wins.
   */
  async grant(params: GrantDeviceExecParams): Promise<DeviceExecGrantItem> {
    return this.db.transaction(async (tx) => {
      await tx
        .update(deviceExecGrants)
        .set({ revokedAt: new Date(), revokedBy: params.grantedBy })
        .where(
          and(
            eq(deviceExecGrants.workspaceId, this.workspaceId),
            eq(deviceExecGrants.deviceId, params.deviceId),
            eq(deviceExecGrants.granteeId, params.granteeId),
            isNull(deviceExecGrants.revokedAt),
          ),
        );
      const [row] = await tx
        .insert(deviceExecGrants)
        .values({
          deviceId: params.deviceId,
          expiresAt: params.expiresAt ?? null,
          grantedBy: params.grantedBy,
          granteeId: params.granteeId,
          note: params.note?.trim() || null,
          workspaceId: this.workspaceId,
        })
        .returning();
      return row;
    });
  }

  /** Revoke a member's active grant on a device. Resolves true when one was revoked. */
  async revoke(params: {
    deviceId: string;
    granteeId: string;
    revokedBy: string;
  }): Promise<boolean> {
    const rows = await this.db
      .update(deviceExecGrants)
      .set({ revokedAt: new Date(), revokedBy: params.revokedBy })
      .where(
        and(
          eq(deviceExecGrants.workspaceId, this.workspaceId),
          eq(deviceExecGrants.deviceId, params.deviceId),
          eq(deviceExecGrants.granteeId, params.granteeId),
          isNull(deviceExecGrants.revokedAt),
        ),
      )
      .returning({ id: deviceExecGrants.id });
    return rows.length > 0;
  }

  /** The member's active, unexpired grant on a device, if any. */
  async findActive(
    deviceId: string,
    granteeId: string,
    now = new Date(),
  ): Promise<DeviceExecGrantItem | undefined> {
    const [row] = await this.db
      .select()
      .from(deviceExecGrants)
      .where(
        and(
          this.active(now),
          eq(deviceExecGrants.deviceId, deviceId),
          eq(deviceExecGrants.granteeId, granteeId),
        ),
      )
      .limit(1);
    return row;
  }

  /** Active, unexpired grants on a device, newest first. */
  async listActive(deviceId: string, now = new Date()): Promise<DeviceExecGrantItem[]> {
    return this.db
      .select()
      .from(deviceExecGrants)
      .where(and(this.active(now), eq(deviceExecGrants.deviceId, deviceId)))
      .orderBy(desc(deviceExecGrants.createdAt));
  }

  /**
   * Active grants on every device of the workspace, newest first, each with
   * its device row and the grantee's and approver's profiles. A grant whose
   * device has left the workspace is dropped. Callers filter to the devices
   * the viewer manages.
   */
  async listActiveWithContext(now = new Date()): Promise<DeviceExecGrantWithContext[]> {
    const grantee = alias(users, 'grantee');
    const granter = alias(users, 'granter');
    const rows = await this.db
      .select({
        createdAt: deviceExecGrants.createdAt,
        deviceId: deviceExecGrants.deviceId,
        enrollerUserId: devices.userId,
        expiresAt: deviceExecGrants.expiresAt,
        friendlyName: devices.friendlyName,
        granteeAvatar: grantee.avatar,
        granteeFullName: grantee.fullName,
        granteeId: deviceExecGrants.granteeId,
        granteeUsername: grantee.username,
        granterAvatar: granter.avatar,
        granterFullName: granter.fullName,
        granterId: deviceExecGrants.grantedBy,
        granterUsername: granter.username,
        hostname: devices.hostname,
        id: deviceExecGrants.id,
        lastUsedAt: deviceExecGrants.lastUsedAt,
        note: deviceExecGrants.note,
        visibility: devices.visibility,
      })
      .from(deviceExecGrants)
      .innerJoin(
        devices,
        and(
          eq(devices.workspaceId, deviceExecGrants.workspaceId),
          eq(devices.deviceId, deviceExecGrants.deviceId),
        ),
      )
      .innerJoin(grantee, eq(grantee.id, deviceExecGrants.granteeId))
      .innerJoin(granter, eq(granter.id, deviceExecGrants.grantedBy))
      .where(this.active(now))
      .orderBy(desc(deviceExecGrants.createdAt));

    return rows.map((r) => ({
      createdAt: r.createdAt,
      device: {
        enrollerUserId: r.enrollerUserId,
        friendlyName: r.friendlyName,
        hostname: r.hostname,
        visibility: r.visibility,
      },
      deviceId: r.deviceId,
      expiresAt: r.expiresAt,
      grantedBy: {
        avatar: r.granterAvatar,
        fullName: r.granterFullName,
        id: r.granterId,
        username: r.granterUsername,
      },
      grantee: {
        avatar: r.granteeAvatar,
        fullName: r.granteeFullName,
        id: r.granteeId,
        username: r.granteeUsername,
      },
      id: r.id,
      lastUsedAt: r.lastUsedAt,
      note: r.note,
    }));
  }

  async touch(id: string): Promise<void> {
    await this.db
      .update(deviceExecGrants)
      .set({ lastUsedAt: new Date() })
      .where(and(eq(deviceExecGrants.id, id), eq(deviceExecGrants.workspaceId, this.workspaceId)));
  }
}
