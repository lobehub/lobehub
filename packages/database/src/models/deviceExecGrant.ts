import type { DeviceGrantScope } from '@lobechat/types';
import { and, desc, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type {
  DeviceExecGrantItem,
  DeviceExecGrantStatus,
  DeviceExecRequestContext,
  NewDeviceExecGrant,
} from '../schemas';
import {
  agentOperations,
  agents,
  channelJobs,
  channels,
  deviceExecGrants,
  devices,
  users,
} from '../schemas';
import type { LobeChatDatabase } from '../type';

/**
 * Verified execution context of a caller asking to run commands on a device,
 * resolved server-side from the signed operation token. Never taken from
 * caller input.
 */
export interface ExecGrantCallerContext {
  agentId?: string;
  channelId?: string;
  operationId?: string;
}

/**
 * Resolve which Agent and Channel an `operationId` belongs to, checking that
 * the operation belongs to `userId` so one person's operation can never be
 * attributed to another.
 */
export const resolveExecCallerContext = async (
  db: LobeChatDatabase,
  params: { operationId?: string | null; userId: string },
): Promise<ExecGrantCallerContext> => {
  const operationId = params.operationId || undefined;
  if (!operationId) return {};

  const [row] = await db
    .select({
      agentId: agentOperations.agentId,
      channelId: channelJobs.channelId,
      userId: agentOperations.userId,
    })
    .from(agentOperations)
    .leftJoin(channelJobs, eq(channelJobs.operationId, agentOperations.id))
    .where(eq(agentOperations.id, operationId))
    .limit(1);

  if (!row || row.userId !== params.userId) return { operationId };

  return {
    agentId: row.agentId ?? undefined,
    channelId: row.channelId ?? undefined,
    operationId,
  };
};

/**
 * An open grant (active, or a request waiting for a decision) with the device
 * it is on, the people it names, and its scope target (for an approved grant)
 * or requesting run context (for a pending request).
 */
export interface DeviceExecGrantWithContext {
  agent: { id: string; title: string | null } | null;
  channel: { id: string; title: string } | null;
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
  operationId: string | null;
  requestContext: DeviceExecRequestContext | null;
  requestedCommand: string | null;
  scope: DeviceGrantScope;
  status: DeviceExecGrantStatus;
}

export interface RequestDeviceExecParams {
  /** The command the request is for, shown to whoever decides it. */
  command?: string | null;
  context?: DeviceExecRequestContext | null;
  deviceId: string;
  /** Canonical `devices.id` when known; populated alongside `deviceId` during migration. */
  deviceUuid?: string | null;
  granteeId: string;
  /** The agent run that asked, NULL for a person's own terminal. */
  operationId?: string | null;
}

/** Longest command kept on a request; the rest is cut, it is only shown to the approver. */
export const DEVICE_EXEC_REQUEST_COMMAND_MAX = 500;

export interface GrantDeviceExecParams {
  deviceId: string;
  /** Canonical `devices.id` when known; populated alongside `deviceId` during migration. */
  deviceUuid?: string | null;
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

/**
 * Selection order when several active grants cover the same call: narrowest
 * reusable scope first, and `once` last so a call already covered by a reusable
 * grant never burns an unspent single-use grant.
 */
const SCOPE_PRIORITY: Record<DeviceGrantScope, number> = {
  agent: 2,
  channel: 1,
  once: 4,
  operation: 0,
  user: 3,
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

  /** Approved, unrevoked, unexpired exec grants (excluding spent `once` grants). */
  private active(now: Date) {
    return and(
      this.own,
      eq(deviceExecGrants.status, 'approved'),
      isNull(deviceExecGrants.revokedAt),
      or(isNull(deviceExecGrants.expiresAt), gt(deviceExecGrants.expiresAt, now)),
      or(ne(deviceExecGrants.scope, 'once'), isNull(deviceExecGrants.lastUsedAt)),
    );
  }

  /** Scope predicate matching grants that cover `context` (person-wide, or narrowed to this run/channel/agent/once). */
  private matchesContext(context?: ExecGrantCallerContext) {
    const branches = [
      eq(deviceExecGrants.scope, 'user'),
      and(
        eq(deviceExecGrants.scope, 'once'),
        isNull(deviceExecGrants.lastUsedAt),
        context?.operationId
          ? eq(deviceExecGrants.operationId, context.operationId)
          : isNull(deviceExecGrants.operationId),
      ),
    ];

    if (context?.operationId) {
      branches.push(
        and(
          eq(deviceExecGrants.scope, 'operation'),
          eq(deviceExecGrants.operationId, context.operationId),
        ),
      );
    }

    if (context?.agentId) {
      branches.push(
        and(eq(deviceExecGrants.scope, 'agent'), eq(deviceExecGrants.agentId, context.agentId)),
      );
    }

    if (context?.agentId && context?.channelId) {
      branches.push(
        and(
          eq(deviceExecGrants.scope, 'channel'),
          eq(deviceExecGrants.agentId, context.agentId),
          eq(deviceExecGrants.channelId, context.channelId),
        ),
      );
    }

    return or(...branches);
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
   * device and run (so two Agents running concurrently are answered apart):
   * asking again from the same run refreshes its command and context instead of
   * adding another. `created` is false when an existing request was reused, so
   * the caller notifies the approver only once.
   */
  async request(
    params: RequestDeviceExecParams,
  ): Promise<{ created: boolean; request: DeviceExecGrantItem }> {
    const command = params.command?.slice(0, DEVICE_EXEC_REQUEST_COMMAND_MAX) || null;
    const operationId = params.operationId ?? params.context?.operationId ?? null;
    const requestContext = operationId
      ? { ...params.context, operationId }
      : (params.context ?? null);
    // The partial unique index on open pending requests makes a concurrent second insert wait
    // for the first and then do nothing, so both callers end up on the same row.
    const [inserted] = await this.db
      .insert(deviceExecGrants)
      .values(
        this.row({
          deviceId: params.deviceId,
          deviceUuid: params.deviceUuid ?? null,
          granteeId: params.granteeId,
          operationId,
          requestContext,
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
      operationId
        ? eq(deviceExecGrants.operationId, operationId)
        : isNull(deviceExecGrants.operationId),
    );
    const [refreshed] = await this.db
      .update(deviceExecGrants)
      .set({
        ...(requestContext ? { requestContext } : {}),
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
   * Approve or reject a pending request. Approving turns it into an active
   * grant of `scope` (default `'user'` for callers that predate scopes),
   * replacing only an earlier grant of the exact same scope and target.
   * Rejecting closes it. Resolves the updated row, or `undefined` when the
   * request is no longer pending (decided elsewhere, withdrawn).
   */
  async decide(params: {
    decidedBy: string;
    decision: 'approve' | 'reject';
    /** Approve only; absent = no expiry. */
    expiresAt?: Date | null;
    id: string;
    note?: string | null;
    /** Approve only; defaults to `'user'` for backwards compatibility. */
    scope?: DeviceGrantScope;
    /** Verified target ids for scoped approvals (`agent` / `channel` / `operation`). */
    target?: ExecGrantCallerContext;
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

      const [pending] = await tx.select().from(deviceExecGrants).where(stillPending).for('update');
      if (!pending) return undefined;

      const scope: DeviceGrantScope = params.scope ?? 'user';
      const operationId =
        pending.operationId ??
        pending.requestContext?.operationId ??
        params.target?.operationId ??
        null;
      const agentId =
        scope === 'agent' || scope === 'channel' ? (params.target?.agentId ?? null) : null;
      const channelId = scope === 'channel' ? (params.target?.channelId ?? null) : null;

      assertDeviceGrantTarget({
        action: 'exec',
        agentId,
        channelId,
        operationId,
        scope,
      });

      const [row] = await tx
        .update(deviceExecGrants)
        .set({
          agentId,
          channelId,
          expiresAt: params.expiresAt ?? null,
          grantedBy: params.decidedBy,
          note: sql`coalesce(${params.note?.trim() || null}, ${deviceExecGrants.note})`,
          operationId,
          scope,
          status: 'approved',
        })
        .where(stillPending)
        .returning();
      if (!row) return undefined;

      // Supersede only earlier active grants of the exact same scope and target so approving one
      // Agent or Channel never wipes out a grant for another. `once` grants do not supersede each other.
      const sameTarget =
        scope === 'user'
          ? eq(deviceExecGrants.scope, 'user')
          : scope === 'agent'
            ? and(eq(deviceExecGrants.scope, 'agent'), eq(deviceExecGrants.agentId, agentId!))
            : scope === 'channel'
              ? and(
                  eq(deviceExecGrants.scope, 'channel'),
                  eq(deviceExecGrants.agentId, agentId!),
                  eq(deviceExecGrants.channelId, channelId!),
                )
              : scope === 'operation'
                ? and(
                    eq(deviceExecGrants.scope, 'operation'),
                    eq(deviceExecGrants.operationId, operationId!),
                  )
                : undefined;

      if (sameTarget) {
        await tx
          .update(deviceExecGrants)
          .set({ revokedAt: now, revokedBy: params.decidedBy })
          .where(
            and(
              this.own,
              eq(deviceExecGrants.deviceId, row.deviceId),
              eq(deviceExecGrants.granteeId, row.granteeId),
              isNull(deviceExecGrants.revokedAt),
              ne(deviceExecGrants.id, row.id),
              or(
                and(eq(deviceExecGrants.status, 'approved'), sameTarget),
                scope === 'user' ? eq(deviceExecGrants.status, 'pending') : undefined,
              ),
            ),
          );
      }
      return row;
    });
  }

  /**
   * Grant `granteeId` person-wide exec on a device (`scope = 'user'`).
   * Granting again replaces any earlier person-wide grant, so the new expiry wins.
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
        agentId: null,
        channelId: null,
        expiresAt: params.expiresAt ?? null,
        grantedBy: params.grantedBy,
        note: params.note?.trim() || null,
        scope: 'user' as const,
        status: 'approved' as const,
      };
      // Any pending requests from the member are satisfied by a person-wide grant; turn the
      // newest one into the grant row so whoever waits on it sees it approved instead of withdrawn.
      const [latestPending] = await tx
        .select({ id: deviceExecGrants.id })
        .from(deviceExecGrants)
        .where(and(member, eq(deviceExecGrants.status, 'pending')))
        .orderBy(desc(deviceExecGrants.createdAt))
        .limit(1);

      let approved: DeviceExecGrantItem | undefined;
      if (latestPending) {
        [approved] = await tx
          .update(deviceExecGrants)
          .set(values)
          .where(eq(deviceExecGrants.id, latestPending.id))
          .returning();
      }
      await tx
        .update(deviceExecGrants)
        .set({ revokedAt: new Date(), revokedBy: params.grantedBy })
        .where(
          and(
            member,
            or(
              eq(deviceExecGrants.status, 'pending'),
              and(eq(deviceExecGrants.status, 'approved'), eq(deviceExecGrants.scope, 'user')),
            ),
            approved ? ne(deviceExecGrants.id, approved.id) : undefined,
          ),
        );
      if (approved) return approved;
      const [row] = await tx
        .insert(deviceExecGrants)
        .values(
          this.row({
            ...values,
            deviceId: params.deviceId,
            deviceUuid: params.deviceUuid ?? null,
            granteeId: params.granteeId,
          }),
        )
        .returning();
      return row;
    });
  }

  /** Revoke a member's active grants on a device. Resolves true when at least one was revoked. */
  async revoke(params: {
    deviceId: string;
    granteeId: string;
    revokedBy: string;
  }): Promise<boolean> {
    return (await this.revokeOpen(params)).length > 0;
  }

  /** Revoke a single open grant or pending request by id. */
  async revokeById(params: { deviceId: string; id: string; revokedBy: string }): Promise<boolean> {
    const rows = await this.db
      .update(deviceExecGrants)
      .set({ revokedAt: new Date(), revokedBy: params.revokedBy })
      .where(
        and(
          this.own,
          eq(deviceExecGrants.id, params.id),
          eq(deviceExecGrants.deviceId, params.deviceId),
          isNull(deviceExecGrants.revokedAt),
        ),
      )
      .returning({ id: deviceExecGrants.id });
    return rows.length > 0;
  }

  /**
   * Revoke all open grants and pending requests for a member on a device.
   * Resolves the ids of the rows it closed.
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

  private async listMatching(
    deviceId: string,
    granteeId: string,
    context?: ExecGrantCallerContext,
    now = new Date(),
    deviceUuid?: string | null,
    legacyDeviceId?: string | null,
  ): Promise<DeviceExecGrantItem[]> {
    const devicePredicates = [eq(deviceExecGrants.deviceId, deviceId)];
    if (legacyDeviceId && legacyDeviceId !== deviceId) {
      devicePredicates.push(eq(deviceExecGrants.deviceId, legacyDeviceId));
    }
    if (deviceUuid) {
      devicePredicates.push(eq(deviceExecGrants.deviceUuid, deviceUuid));
    }

    const rows = await this.db
      .select()
      .from(deviceExecGrants)
      .where(
        and(
          this.active(now),
          or(...devicePredicates),
          eq(deviceExecGrants.granteeId, granteeId),
          this.matchesContext(context),
        ),
      )
      .orderBy(desc(deviceExecGrants.createdAt));

    return rows.sort((a, b) => SCOPE_PRIORITY[a.scope] - SCOPE_PRIORITY[b.scope]);
  }

  /**
   * The best active, unexpired grant covering `granteeId` (and `context`, when
   * called from an agent run) on a device. Read-only: never consumes a `once`
   * grant.
   */
  async findActive(
    deviceId: string,
    granteeId: string,
    context?: ExecGrantCallerContext,
    now = new Date(),
  ): Promise<DeviceExecGrantItem | undefined> {
    const rows = await this.listMatching(deviceId, granteeId, context, now);
    return rows[0];
  }

  /**
   * Same as {@link findActive}, matching across canonical `deviceUuid`,
   * canonical `deviceId`, and an optional `legacyDeviceId` so historical grants
   * continue to authorize calls after canonical/binding migration.
   */
  async findActiveForDevice(params: {
    context?: ExecGrantCallerContext;
    deviceId: string;
    deviceUuid?: string | null;
    granteeId: string;
    legacyDeviceId?: string | null;
    now?: Date;
  }): Promise<DeviceExecGrantItem | undefined> {
    const rows = await this.listMatching(
      params.deviceId,
      params.granteeId,
      params.context,
      params.now ?? new Date(),
      params.deviceUuid,
      params.legacyDeviceId,
    );
    return rows[0];
  }

  /**
   * Atomically spend an unspent `once` grant. Resolves true only for the one
   * caller that stamped `lastUsedAt`, so concurrent calls never both pass.
   */
  async consumeOnce(id: string, now = new Date()): Promise<boolean> {
    const [row] = await this.db
      .update(deviceExecGrants)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(deviceExecGrants.id, id),
          this.own,
          eq(deviceExecGrants.status, 'approved'),
          eq(deviceExecGrants.scope, 'once'),
          isNull(deviceExecGrants.revokedAt),
          isNull(deviceExecGrants.lastUsedAt),
          or(isNull(deviceExecGrants.expiresAt), gt(deviceExecGrants.expiresAt, now)),
        ),
      )
      .returning({ id: deviceExecGrants.id });
    return !!row;
  }

  /**
   * Find an active grant covering `context`, atomically spending it when only a
   * `once` grant matches. Prefer reusable scopes so a call already covered by
   * `operation`/`channel`/`agent`/`user` never burns an unspent `once` grant.
   */
  async acquireActive(
    deviceId: string,
    granteeId: string,
    context?: ExecGrantCallerContext,
    now = new Date(),
  ): Promise<{ grant: DeviceExecGrantItem; singleUse: boolean } | undefined> {
    return this.acquireActiveForDevice({ context, deviceId, granteeId, now });
  }

  /**
   * Same as {@link acquireActive}, matching across canonical `deviceUuid`,
   * canonical `deviceId`, and optional `legacyDeviceId`.
   */
  async acquireActiveForDevice(params: {
    context?: ExecGrantCallerContext;
    deviceId: string;
    deviceUuid?: string | null;
    granteeId: string;
    legacyDeviceId?: string | null;
    now?: Date;
  }): Promise<{ grant: DeviceExecGrantItem; singleUse: boolean } | undefined> {
    const now = params.now ?? new Date();
    const candidates = await this.listMatching(
      params.deviceId,
      params.granteeId,
      params.context,
      now,
      params.deviceUuid,
      params.legacyDeviceId,
    );
    for (const grant of candidates) {
      if (grant.scope !== 'once') return { grant, singleUse: false };
      if (await this.consumeOnce(grant.id, now)) {
        return { grant: { ...grant, lastUsedAt: now }, singleUse: true };
      }
    }
    return undefined;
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
   * waiting for a decision), newest first, each with its device row, the
   * grantee's and approver's profiles, and its scope target (or, while pending,
   * the requesting Agent and Channel). A grant whose device has left the
   * workspace is dropped. Callers filter to the devices the viewer manages.
   */
  async listActiveWithContext(now = new Date()): Promise<DeviceExecGrantWithContext[]> {
    const grantee = alias(users, 'grantee');
    const granter = alias(users, 'granter');
    const resolvedOpId = sql`coalesce(${deviceExecGrants.operationId}, ${deviceExecGrants.requestContext}->>'operationId')`;
    const resolvedAgentId = sql<
      string | null
    >`CASE WHEN ${deviceExecGrants.status} = 'pending' THEN ${agentOperations.agentId} ELSE ${deviceExecGrants.agentId} END`;
    const resolvedChannelId = sql<
      string | null
    >`CASE WHEN ${deviceExecGrants.status} = 'pending' THEN ${channelJobs.channelId} ELSE ${deviceExecGrants.channelId} END`;

    const rows = await this.db
      .select({
        agentId: resolvedAgentId,
        agentTitle: agents.title,
        channelId: resolvedChannelId,
        channelTitle: channels.title,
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
        operationId: deviceExecGrants.operationId,
        requestContext: deviceExecGrants.requestContext,
        requestedCommand: deviceExecGrants.requestedCommand,
        scope: deviceExecGrants.scope,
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
      .leftJoin(agentOperations, eq(agentOperations.id, resolvedOpId))
      .leftJoin(channelJobs, eq(channelJobs.operationId, agentOperations.id))
      .leftJoin(agents, eq(agents.id, resolvedAgentId))
      .leftJoin(channels, eq(channels.id, resolvedChannelId))
      .where(this.open(now))
      .orderBy(desc(deviceExecGrants.createdAt));

    return rows.map((r) => ({
      agent: r.agentId ? { id: r.agentId, title: r.agentTitle } : null,
      channel: r.channelId && r.channelTitle ? { id: r.channelId, title: r.channelTitle } : null,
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
      operationId: r.operationId ?? r.requestContext?.operationId ?? null,
      requestContext: r.requestContext,
      requestedCommand: r.requestedCommand,
      scope: r.scope,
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
