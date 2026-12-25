import { and, desc, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type {
  DeviceExecGrantItem,
  DeviceExecGrantStatus,
  DeviceExecRequestContext,
  NewDeviceExecGrant,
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

/** The columns that say what a grant covers. */
export type DeviceGrantTarget = Pick<
  NewDeviceExecGrant,
  'action' | 'agentId' | 'channelId' | 'jobId' | 'operationId' | 'scope' | 'workingDirectory'
>;

/**
 * Throws unless a grant names exactly what its action and scope read. The table
 * does not enforce this, so every write that sets one of these columns must
 * call it: a missing target would leave the grant unclear about what it covers,
 * and a spare one would delete a wide grant along with an Agent, Channel or job
 * it does not name.
 */
export const assertDeviceGrantTarget = (target: DeviceGrantTarget) => {
  // The column defaults.
  const action = target.action ?? 'exec';
  const scope = target.scope ?? 'once';

  const expectSet = (column: keyof DeviceGrantTarget, expected: boolean) => {
    if (!!target[column] === expected) return;
    throw new Error(
      `A device grant (action ${action}, scope ${scope}) ${expected ? 'needs' : 'cannot have'} ${column}`,
    );
  };

  if (action === 'run' && scope === 'operation')
    throw new Error('A device grant to run an Agent cannot have operation scope');
  // An `exec` grant of any scope may record the run that asked.
  if (scope === 'operation') expectSet('operationId', true);
  expectSet('agentId', scope === 'agent' || scope === 'channel');
  expectSet('channelId', scope === 'channel');
  expectSet('jobId', action === 'run' && scope === 'once');
  expectSet('workingDirectory', action === 'run');
};

/** Grants to run commands on workspace devices; every query is scoped to one workspace. */
export class DeviceExecGrantModel {
  constructor(
    private db: LobeChatDatabase,
    private workspaceId: string,
  ) {}

  /**
   * This workspace's grants to run commands. The table also holds grants for an
   * Agent to run on a device, which must never be read, decided or revoked as one.
   */
  private get own() {
    return and(
      eq(deviceExecGrants.workspaceId, this.workspaceId),
      eq(deviceExecGrants.action, 'exec'),
    );
  }

  /** A row to insert, checked: every insert goes through here. */
  private row(values: Omit<NewDeviceExecGrant, 'workspaceId'>): NewDeviceExecGrant {
    assertDeviceGrantTarget(values);
    return { ...values, workspaceId: this.workspaceId };
  }

  private active(now: Date) {
    return and(
      this.own,
      eq(deviceExecGrants.status, 'approved'),
      // Nothing here knows which run is asking, so a grant narrowed to one use, run, Agent or
      // Channel must not pass for the person-wide grant these lookups answer with.
      eq(deviceExecGrants.scope, 'user'),
      isNull(deviceExecGrants.revokedAt),
      or(isNull(deviceExecGrants.expiresAt), gt(deviceExecGrants.expiresAt, now)),
    );
  }

  /** Active grants and requests still waiting for a decision. */
  private open(now: Date) {
    return or(
      this.active(now),
      and(this.own, eq(deviceExecGrants.status, 'pending'), isNull(deviceExecGrants.revokedAt)),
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
    // The partial unique index on open pending requests makes a concurrent second insert wait
    // for the first and then do nothing, so both callers end up on the same row.
    const [inserted] = await this.db
      .insert(deviceExecGrants)
      .values(
        this.row({
          deviceId: params.deviceId,
          granteeId: params.granteeId,
          requestContext: params.context ?? null,
          requestedCommand: command,
          status: 'pending',
        }),
      )
      .onConflictDoNothing()
      .returning();
    if (inserted) return { created: true, request: inserted };

    const pendingOf = and(
      this.own,
      eq(deviceExecGrants.deviceId, params.deviceId),
      eq(deviceExecGrants.granteeId, params.granteeId),
      eq(deviceExecGrants.status, 'pending'),
      isNull(deviceExecGrants.revokedAt),
    );
    const [refreshed] = await this.db
      .update(deviceExecGrants)
      .set({
        ...(params.context ? { requestContext: params.context } : {}),
        ...(command ? { requestedCommand: command } : {}),
        updatedAt: new Date(),
      })
      .where(pendingOf)
      .returning();
    if (refreshed) return { created: false, request: refreshed };
    // Decided between the insert and the update: ask again.
    return this.request(params);
  }

  /** One row of this workspace by id. */
  async findById(id: string): Promise<DeviceExecGrantItem | undefined> {
    const [row] = await this.db
      .select()
      .from(deviceExecGrants)
      .where(and(eq(deviceExecGrants.id, id), this.own))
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
      // Conditional on the row still being pending: a concurrent decision waits on the row lock,
      // then matches nothing, so only the first one wins.
      const stillPending = and(
        eq(deviceExecGrants.id, params.id),
        this.own,
        eq(deviceExecGrants.status, 'pending'),
        isNull(deviceExecGrants.revokedAt),
      );
      const now = new Date();
      if (params.decision === 'reject') {
        const [row] = await tx
          .update(deviceExecGrants)
          .set({ revokedAt: now, revokedBy: params.decidedBy, status: 'rejected' })
          .where(stillPending)
          .returning();
        return row;
      }

      const [row] = await tx
        .update(deviceExecGrants)
        .set({
          expiresAt: params.expiresAt ?? null,
          grantedBy: params.decidedBy,
          note: sql`coalesce(${params.note?.trim() || null}, ${deviceExecGrants.note})`,
          // Approving opens the device to the member, whoever or whatever runs the command.
          scope: 'user',
          status: 'approved',
        })
        .where(stillPending)
        .returning();
      if (!row) return undefined;

      // The approved request becomes the member's one active grant on the device.
      await tx
        .update(deviceExecGrants)
        .set({ revokedAt: now, revokedBy: params.decidedBy })
        .where(
          and(
            this.own,
            eq(deviceExecGrants.deviceId, row.deviceId),
            eq(deviceExecGrants.granteeId, row.granteeId),
            eq(deviceExecGrants.status, 'approved'),
            isNull(deviceExecGrants.revokedAt),
            ne(deviceExecGrants.id, row.id),
          ),
        );
      return row;
    });
  }

  /**
   * Grant `granteeId` exec on a device. A member holds one active grant per
   * device: granting again replaces the earlier one, so the new expiry wins.
   */
  async grant(params: GrantDeviceExecParams): Promise<DeviceExecGrantItem> {
    return this.db.transaction(async (tx) => {
      const member = and(
        this.own,
        eq(deviceExecGrants.deviceId, params.deviceId),
        eq(deviceExecGrants.granteeId, params.granteeId),
        isNull(deviceExecGrants.revokedAt),
      );
      const values = {
        expiresAt: params.expiresAt ?? null,
        grantedBy: params.grantedBy,
        note: params.note?.trim() || null,
        scope: 'user' as const,
        status: 'approved' as const,
      };
      // A pending request from the member becomes the grant, so whoever waits on it sees it
      // approved instead of withdrawn.
      const [approved] = await tx
        .update(deviceExecGrants)
        .set(values)
        .where(and(member, eq(deviceExecGrants.status, 'pending')))
        .returning();
      await tx
        .update(deviceExecGrants)
        .set({ revokedAt: new Date(), revokedBy: params.grantedBy })
        .where(
          and(
            member,
            eq(deviceExecGrants.status, 'approved'),
            approved ? ne(deviceExecGrants.id, approved.id) : undefined,
          ),
        );
      if (approved) return approved;
      const [row] = await tx
        .insert(deviceExecGrants)
        .values(this.row({ ...values, deviceId: params.deviceId, granteeId: params.granteeId }))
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
          this.own,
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
      .where(and(eq(deviceExecGrants.id, id), this.own));
  }
}
