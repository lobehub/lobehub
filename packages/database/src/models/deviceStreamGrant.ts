import type { DeviceGrantAction } from '@lobechat/types';
import { IN_FLIGHT_OPERATION_STATUS_LIST } from '@lobechat/types';
import { and, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';

import type { DeviceExecGrantItem, NewDeviceExecGrant } from '../schemas';
import { agentOperations, agents, deviceExecGrants, users } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { assertDeviceGrantTarget } from './deviceExecGrant';

/** What a colleague may do with someone's screen. `control` includes watching. */
export type DeviceStreamAccess = Extract<DeviceGrantAction, 'control' | 'view'>;

const STREAM_ACTIONS: DeviceStreamAccess[] = ['control', 'view'];

/** Longest reason kept on a request. */
export const DEVICE_STREAM_REASON_MAX = 500;

/** Whose screen it is, and which of their own devices shows it. */
export interface DeviceStreamScreen {
  ownerId: string;
  personalDeviceId: string;
}

export interface RequestDeviceStreamParams {
  access: DeviceStreamAccess;
  deviceId: string;
  deviceUuid?: string | null;
  granteeId: string;
  /** The run the request is for, when it is for one. */
  operationId?: string | null;
  reason?: string | null;
}

/** An open grant or request with who it is for and the Agent whose run it follows. */
export interface DeviceStreamGrantWithContext {
  access: DeviceStreamAccess;
  agent: { id: string; title: string | null } | null;
  createdAt: Date;
  expiresAt: Date | null;
  grantee: { avatar: string | null; fullName: string | null; id: string; username: string | null };
  id: string;
  lastUsedAt: Date | null;
  /** Ends with the run, whatever `expiresAt` says. */
  operationId: string | null;
  reason: string | null;
  scope: DeviceExecGrantItem['scope'];
  status: DeviceExecGrantItem['status'];
}

/**
 * Grants for one member to watch, or control, the screen of a colleague's computer. They share
 * `device_exec_grants` with the grants to run commands, told apart by `action`; every query here
 * is held to the two stream actions, as every one in `DeviceExecGrantModel` is to `exec`.
 *
 * A grant either follows one run (`operation` scope: it stops counting when the run settles) or
 * holds for a while (`user` scope). Both always have an end date.
 *
 * Each is for one `screen`, kept on the row. When the workspace's row for the computer passes to
 * another member, what the last owner was asked or allowed no longer counts here.
 */
export class DeviceStreamGrantModel {
  constructor(
    private db: LobeChatDatabase,
    private workspaceId: string,
    private screen: DeviceStreamScreen,
  ) {}

  private get own() {
    return and(
      eq(deviceExecGrants.workspaceId, this.workspaceId),
      inArray(deviceExecGrants.action, STREAM_ACTIONS),
    );
  }

  private get sameScreen() {
    return sql`(${deviceExecGrants.requestContext}->'screen'->>'ownerId' = ${this.screen.ownerId} and ${deviceExecGrants.requestContext}->'screen'->>'personalDeviceId' = ${this.screen.personalDeviceId})`;
  }

  /** The run a grant follows has not settled. Read live, so the grant ends with it. */
  private get runInFlight() {
    return sql`exists (select 1 from ${agentOperations} where ${agentOperations.id} = ${deviceExecGrants.operationId} and ${inArray(agentOperations.status, [...IN_FLIGHT_OPERATION_STATUS_LIST])})`;
  }

  private active(now: Date) {
    return and(
      this.own,
      this.sameScreen,
      eq(deviceExecGrants.status, 'approved'),
      isNull(deviceExecGrants.revokedAt),
      // No end date matches nothing: a screen is never shared for good.
      gt(deviceExecGrants.expiresAt, now),
      or(
        eq(deviceExecGrants.scope, 'user'),
        and(eq(deviceExecGrants.scope, 'operation'), this.runInFlight),
      ),
    );
  }

  private get pending() {
    return and(
      this.own,
      this.sameScreen,
      eq(deviceExecGrants.status, 'pending'),
      isNull(deviceExecGrants.revokedAt),
    );
  }

  /**
   * Ask to watch or control a device. Asking again for the same access and run refreshes the
   * reason; `created` is then false, so the owner is told only once.
   */
  async request(
    params: RequestDeviceStreamParams,
  ): Promise<{ created: boolean; request: DeviceExecGrantItem }> {
    const reason = params.reason?.trim().slice(0, DEVICE_STREAM_REASON_MAX) || null;
    const operationId = params.operationId ?? null;
    const values: NewDeviceExecGrant = {
      action: params.access,
      deviceId: params.deviceId,
      deviceUuid: params.deviceUuid ?? null,
      granteeId: params.granteeId,
      note: reason,
      operationId,
      requestContext: { ...(operationId ? { operationId } : {}), screen: this.screen },
      status: 'pending',
      workspaceId: this.workspaceId,
    };
    assertDeviceGrantTarget(values);
    const sameAsk = and(
      eq(deviceExecGrants.action, params.access),
      eq(deviceExecGrants.deviceId, params.deviceId),
      eq(deviceExecGrants.granteeId, params.granteeId),
      operationId
        ? eq(deviceExecGrants.operationId, operationId)
        : isNull(deviceExecGrants.operationId),
    );
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // One still waiting on the computer's last owner would hold the place of this one, and the
      // owner now would never hear of it.
      await this.db
        .update(deviceExecGrants)
        .set({ revokedAt: new Date() })
        .where(
          and(
            this.own,
            sameAsk,
            eq(deviceExecGrants.status, 'pending'),
            isNull(deviceExecGrants.revokedAt),
            sql`${this.sameScreen} is not true`,
          ),
        );

      const [inserted] = await this.db
        .insert(deviceExecGrants)
        .values(values)
        .onConflictDoNothing()
        .returning();
      if (inserted) return { created: true, request: inserted };

      const [refreshed] = await this.db
        .update(deviceExecGrants)
        .set({ ...(reason ? { note: reason } : {}), updatedAt: new Date() })
        .where(and(this.pending, sameAsk))
        .returning();
      if (refreshed) return { created: false, request: refreshed };
      // Decided between the insert and the update: ask again.
    }
    throw new Error('Could not open a stream request');
  }

  async findById(id: string): Promise<DeviceExecGrantItem | undefined> {
    const [row] = await this.db
      .select()
      .from(deviceExecGrants)
      .where(and(eq(deviceExecGrants.id, id), this.own))
      .limit(1);
    return row;
  }

  /**
   * Answer a pending request. The owner may give less than was asked (`view` for `control`), never
   * more. Resolves `undefined` when it is no longer pending.
   */
  async decide(
    params: { decidedBy: string; id: string } & (
      | { decision: 'approve'; access: DeviceStreamAccess; expiresAt: Date; followRun: boolean }
      | { decision: 'reject' }
    ),
  ): Promise<DeviceExecGrantItem | undefined> {
    const stillPending = and(eq(deviceExecGrants.id, params.id), this.pending);
    if (params.decision === 'reject') {
      const [row] = await this.db
        .update(deviceExecGrants)
        .set({ revokedAt: new Date(), revokedBy: params.decidedBy, status: 'rejected' })
        .where(stillPending)
        .returning();
      return row;
    }

    return this.db.transaction(async (tx) => {
      const [request] = await tx.select().from(deviceExecGrants).where(stillPending).for('update');
      if (!request) return undefined;
      if (request.action === 'view' && params.access === 'control')
        throw new Error('A request to watch cannot be answered with control');

      const scope = params.followRun ? ('operation' as const) : ('user' as const);
      assertDeviceGrantTarget({
        action: params.access,
        operationId: request.operationId,
        scope,
      });
      const [row] = await tx
        .update(deviceExecGrants)
        .set({
          action: params.access,
          expiresAt: params.expiresAt,
          grantedBy: params.decidedBy,
          scope,
          status: 'approved',
        })
        .where(stillPending)
        .returning();
      return row;
    });
  }

  /** The member's grant that allows `access` now. One to control also allows watching. */
  async findActive(
    deviceId: string,
    granteeId: string,
    access: DeviceStreamAccess,
    now = new Date(),
  ): Promise<DeviceExecGrantItem | undefined> {
    const rows = await this.db
      .select()
      .from(deviceExecGrants)
      .where(
        and(
          this.active(now),
          eq(deviceExecGrants.deviceId, deviceId),
          eq(deviceExecGrants.granteeId, granteeId),
          access === 'control' ? eq(deviceExecGrants.action, 'control') : undefined,
        ),
      )
      .orderBy(desc(deviceExecGrants.expiresAt));
    // The exact one first, so watching goes on when the grant to control is taken back.
    return rows.find((row) => row.action === access) ?? rows[0];
  }

  /** The member's own newest request on a device that waits for an answer. */
  async findPending(deviceId: string, granteeId: string): Promise<DeviceExecGrantItem | undefined> {
    const [row] = await this.db
      .select()
      .from(deviceExecGrants)
      .where(
        and(
          this.pending,
          eq(deviceExecGrants.deviceId, deviceId),
          eq(deviceExecGrants.granteeId, granteeId),
        ),
      )
      .orderBy(desc(deviceExecGrants.createdAt))
      .limit(1);
    return row;
  }

  async touch(id: string, now = new Date()): Promise<void> {
    await this.db
      .update(deviceExecGrants)
      .set({ lastUsedAt: now })
      .where(and(eq(deviceExecGrants.id, id), this.own));
  }

  /**
   * Take back a grant, or withdraw a request. Resolves the row as this closed it, so an approval
   * that came in meanwhile shows; `undefined` when it was already closed.
   */
  async revoke(params: {
    deviceId: string;
    id: string;
    revokedBy: string;
  }): Promise<DeviceExecGrantItem | undefined> {
    const [row] = await this.db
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
      .returning();
    return row;
  }

  /** Who may watch or control the device now, and who is asking; newest first. */
  async listOpen(deviceId: string, now = new Date()): Promise<DeviceStreamGrantWithContext[]> {
    const rows = await this.db
      .select({
        agentId: agents.id,
        agentTitle: agents.title,
        grant: deviceExecGrants,
        grantee: {
          avatar: users.avatar,
          fullName: users.fullName,
          id: users.id,
          username: users.username,
        },
      })
      .from(deviceExecGrants)
      .innerJoin(users, eq(users.id, deviceExecGrants.granteeId))
      .leftJoin(agentOperations, eq(agentOperations.id, deviceExecGrants.operationId))
      .leftJoin(agents, eq(agents.id, agentOperations.agentId))
      .where(and(eq(deviceExecGrants.deviceId, deviceId), or(this.active(now), this.pending)))
      .orderBy(desc(deviceExecGrants.createdAt));

    return rows.map(({ agentId, agentTitle, grant, grantee }) => ({
      access: grant.action as DeviceStreamAccess,
      agent: agentId ? { id: agentId, title: agentTitle } : null,
      createdAt: grant.createdAt,
      expiresAt: grant.expiresAt,
      grantee,
      id: grant.id,
      lastUsedAt: grant.lastUsedAt,
      operationId: grant.operationId,
      reason: grant.note,
      scope: grant.scope,
      status: grant.status,
    }));
  }
}
