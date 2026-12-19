import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type {
  DeviceExecGrantItem,
  DeviceExecGrantStatus,
  DeviceExecRequestContext,
} from '../schemas';
import { deviceExecGrants, devices, users } from '../schemas';
import type { LobeChatDatabase } from '../type';

/**
 * An open grant (active, or a request waiting for a decision) with the device
 * it is on and the people it names, for a cross-device list.
 */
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
  /** NULL while the request is pending. */
  grantedBy: {
    avatar: string | null;
    fullName: string | null;
    id: string;
    username: string | null;
  } | null;
  grantee: { avatar: string | null; fullName: string | null; id: string; username: string | null };
  id: string;
  lastUsedAt: Date | null;
  note: string | null;
  requestContext: DeviceExecRequestContext | null;
  requestedCommand: string | null;
  status: DeviceExecGrantStatus;
}

export interface RequestDeviceExecParams {
  /** The command the request is for, shown to whoever decides it. */
  command?: string | null;
  context?: DeviceExecRequestContext | null;
  deviceId: string;
  granteeId: string;
}

/** Longest command kept on a request; the rest is cut, it is only shown to the approver. */
export const DEVICE_EXEC_REQUEST_COMMAND_MAX = 500;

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
      eq(deviceExecGrants.status, 'approved'),
      isNull(deviceExecGrants.revokedAt),
      or(isNull(deviceExecGrants.expiresAt), gt(deviceExecGrants.expiresAt, now)),
    );
  }

  /** Active grants and requests still waiting for a decision. */
  private open(now: Date) {
    return or(
      this.active(now),
      and(
        eq(deviceExecGrants.workspaceId, this.workspaceId),
        eq(deviceExecGrants.status, 'pending'),
        isNull(deviceExecGrants.revokedAt),
      ),
    );
  }

  /**
   * Ask for exec on a device. A member holds at most one pending request per
   * device: asking again refreshes its command and context instead of adding
   * another. `created` is false when an existing request was reused, so the
   * caller notifies the approver only once.
   */
  async request(
    params: RequestDeviceExecParams,
  ): Promise<{ created: boolean; request: DeviceExecGrantItem }> {
    const command = params.command?.slice(0, DEVICE_EXEC_REQUEST_COMMAND_MAX) || null;
    return this.db.transaction(async (tx) => {
      const [pending] = await tx
        .select()
        .from(deviceExecGrants)
        .where(
          and(
            eq(deviceExecGrants.workspaceId, this.workspaceId),
            eq(deviceExecGrants.deviceId, params.deviceId),
            eq(deviceExecGrants.granteeId, params.granteeId),
            eq(deviceExecGrants.status, 'pending'),
            isNull(deviceExecGrants.revokedAt),
          ),
        )
        .limit(1);
      if (pending) {
        const [row] = await tx
          .update(deviceExecGrants)
          .set({
            requestContext: params.context ?? pending.requestContext,
            requestedCommand: command ?? pending.requestedCommand,
          })
          .where(eq(deviceExecGrants.id, pending.id))
          .returning();
        return { created: false, request: row };
      }
      const [row] = await tx
        .insert(deviceExecGrants)
        .values({
          deviceId: params.deviceId,
          granteeId: params.granteeId,
          requestContext: params.context ?? null,
          requestedCommand: command,
          status: 'pending',
          workspaceId: this.workspaceId,
        })
        .returning();
      return { created: true, request: row };
    });
  }

  /** One row of this workspace by id. */
  async findById(id: string): Promise<DeviceExecGrantItem | undefined> {
    const [row] = await this.db
      .select()
      .from(deviceExecGrants)
      .where(and(eq(deviceExecGrants.id, id), eq(deviceExecGrants.workspaceId, this.workspaceId)))
      .limit(1);
    return row;
  }

  /**
   * Approve or reject a pending request. Approving turns it into the member's
   * active grant on that device (replacing any earlier one); rejecting closes
   * it. Resolves the updated row, or `undefined` when the request is no longer
   * pending (decided elsewhere, withdrawn).
   */
  async decide(params: {
    decidedBy: string;
    decision: 'approve' | 'reject';
    /** Approve only; absent = no expiry. */
    expiresAt?: Date | null;
    id: string;
    note?: string | null;
  }): Promise<DeviceExecGrantItem | undefined> {
    return this.db.transaction(async (tx) => {
      const [pending] = await tx
        .select()
        .from(deviceExecGrants)
        .where(
          and(
            eq(deviceExecGrants.id, params.id),
            eq(deviceExecGrants.workspaceId, this.workspaceId),
            eq(deviceExecGrants.status, 'pending'),
            isNull(deviceExecGrants.revokedAt),
          ),
        )
        .limit(1);
      if (!pending) return undefined;

      const now = new Date();
      if (params.decision === 'reject') {
        const [row] = await tx
          .update(deviceExecGrants)
          .set({ revokedAt: now, revokedBy: params.decidedBy, status: 'rejected' })
          .where(eq(deviceExecGrants.id, pending.id))
          .returning();
        return row;
      }

      // The approved request becomes the member's one active grant on the device.
      await tx
        .update(deviceExecGrants)
        .set({ revokedAt: now, revokedBy: params.decidedBy })
        .where(
          and(
            eq(deviceExecGrants.workspaceId, this.workspaceId),
            eq(deviceExecGrants.deviceId, pending.deviceId),
            eq(deviceExecGrants.granteeId, pending.granteeId),
            eq(deviceExecGrants.status, 'approved'),
            isNull(deviceExecGrants.revokedAt),
          ),
        );
      const [row] = await tx
        .update(deviceExecGrants)
        .set({
          expiresAt: params.expiresAt ?? null,
          grantedBy: params.decidedBy,
          note: params.note?.trim() || pending.note,
          status: 'approved',
        })
        .where(eq(deviceExecGrants.id, pending.id))
        .returning();
      return row;
    });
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
    return (await this.revokeOpen(params)).length > 0;
  }

  /**
   * Revoke a member's active grant on a device and withdraw their pending
   * request there. Resolves the ids of the rows it closed.
   */
  async revokeOpen(params: {
    deviceId: string;
    granteeId: string;
    revokedBy: string;
  }): Promise<string[]> {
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
    return rows.map((row) => row.id);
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

  /** Active grants and pending requests on a device, newest first. */
  async listOpen(deviceId: string, now = new Date()): Promise<DeviceExecGrantItem[]> {
    return this.db
      .select()
      .from(deviceExecGrants)
      .where(and(this.open(now), eq(deviceExecGrants.deviceId, deviceId)))
      .orderBy(desc(deviceExecGrants.createdAt));
  }

  /**
   * Open grants on every device of the workspace (active ones and requests
   * waiting for a decision), newest first, each with its device row and the
   * grantee's and approver's profiles. A grant whose device has left the
   * workspace is dropped. Callers filter to the devices the viewer manages.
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
        requestContext: deviceExecGrants.requestContext,
        requestedCommand: deviceExecGrants.requestedCommand,
        status: deviceExecGrants.status,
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
      .leftJoin(granter, eq(granter.id, deviceExecGrants.grantedBy))
      .where(this.open(now))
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
      grantedBy: r.granterId
        ? {
            avatar: r.granterAvatar,
            fullName: r.granterFullName,
            id: r.granterId,
            username: r.granterUsername,
          }
        : null,
      grantee: {
        avatar: r.granteeAvatar,
        fullName: r.granteeFullName,
        id: r.granteeId,
        username: r.granteeUsername,
      },
      id: r.id,
      lastUsedAt: r.lastUsedAt,
      note: r.note,
      requestContext: r.requestContext,
      requestedCommand: r.requestedCommand,
      status: r.status,
    }));
  }

  async touch(id: string): Promise<void> {
    await this.db
      .update(deviceExecGrants)
      .set({ lastUsedAt: new Date() })
      .where(and(eq(deviceExecGrants.id, id), eq(deviceExecGrants.workspaceId, this.workspaceId)));
  }
}
