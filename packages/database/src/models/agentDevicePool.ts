import type {
  DevicePool,
  DevicePoolBindings,
  DevicePoolMember,
  DevicePoolWithMembers,
} from '@lobechat/types';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';

import {
  agentDevicePoolMembers,
  agentDevicePools,
  agentOperations,
  agents,
  devices,
} from '../schemas';
import type { LobeChatDatabase } from '../type';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';

/**
 * Device pools of one scope: a workspace's pools are shared by every member
 * (the creator column is attribution only), a personal pool belongs to its
 * user. Who may change a pool is the router's call (workspace admins); the
 * model only scopes rows.
 */
export class AgentDevicePoolModel {
  private userId: string;
  private db: LobeChatDatabase;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
  }

  private scope = () => ({ userId: this.userId, workspaceId: this.workspaceId });

  private pools = () => buildWorkspaceWhere(this.scope(), agentDevicePools);

  private members = () => buildWorkspaceWhere(this.scope(), agentDevicePoolMembers);

  /** Every pool of the scope with its members, members ordered by priority. */
  list = async (): Promise<DevicePoolWithMembers[]> => {
    const pools = await this.db
      .select()
      .from(agentDevicePools)
      .where(this.pools())
      .orderBy(asc(agentDevicePools.createdAt));
    if (pools.length === 0) return [];

    const members = await this.db
      .select()
      .from(agentDevicePoolMembers)
      .where(
        and(
          this.members(),
          inArray(
            agentDevicePoolMembers.poolId,
            pools.map((p) => p.id),
          ),
        ),
      )
      .orderBy(asc(agentDevicePoolMembers.priority), asc(agentDevicePoolMembers.createdAt));

    return pools.map((pool) => ({
      ...pool,
      members: members.filter((m) => m.poolId === pool.id),
    }));
  };

  /**
   * The agents of this scope bound to each of `poolIds` (their
   * `agencyConfig.devicePoolId`), keyed by pool id. In a workspace an agent
   * private to another member is only counted, never named.
   */
  listBindings = async (poolIds: string[]): Promise<Record<string, DevicePoolBindings>> => {
    const result: Record<string, DevicePoolBindings> = Object.fromEntries(
      poolIds.map((id) => [id, { agents: [], hiddenCount: 0 }]),
    );
    if (poolIds.length === 0) return result;

    const poolIdOf = sql<string>`${agents.agencyConfig}->>'devicePoolId'`;
    const rows = await this.db
      .select({
        avatar: agents.avatar,
        backgroundColor: agents.backgroundColor,
        id: agents.id,
        name: agents.name,
        poolId: poolIdOf,
        title: agents.title,
        userId: agents.userId,
        visibility: agents.visibility,
      })
      .from(agents)
      .where(
        // Every agent of the scope, private ones of others included so they
        // can be counted (the loop below never names them); the recycle bin
        // stays out.
        and(
          buildWorkspaceWhere(this.scope(), {
            isDeleted: agents.isDeleted,
            userId: agents.userId,
            workspaceId: agents.workspaceId,
          }),
          inArray(poolIdOf, poolIds),
        ),
      )
      .orderBy(asc(agents.createdAt));

    for (const row of rows) {
      const bindings = result[row.poolId];
      if (!bindings) continue;
      // Personal scope: every row is the caller's own.
      const shared = !row.visibility || row.visibility === 'public';
      if (this.workspaceId && !shared && row.userId !== this.userId) {
        bindings.hiddenCount += 1;
        continue;
      }
      bindings.agents.push({
        avatar: row.avatar,
        backgroundColor: row.backgroundColor,
        id: row.id,
        name: row.name,
        title: row.title,
      });
    }
    return result;
  };

  findById = async (id: string): Promise<DevicePoolWithMembers | null> => {
    const pool = await this.db.query.agentDevicePools.findFirst({
      where: and(eq(agentDevicePools.id, id), this.pools()),
    });
    if (!pool) return null;
    return { ...pool, members: await this.listMembers(id) };
  };

  create = async (params: { description?: string | null; name: string }): Promise<DevicePool> => {
    const [row] = await this.db
      .insert(agentDevicePools)
      .values(buildWorkspacePayload(this.scope(), params))
      .returning();
    return row;
  };

  update = async (
    id: string,
    value: { description?: string | null; name?: string },
  ): Promise<DevicePool | undefined> => {
    const [row] = await this.db
      .update(agentDevicePools)
      .set({ ...value, updatedAt: new Date() })
      .where(and(eq(agentDevicePools.id, id), this.pools()))
      .returning();
    return row;
  };

  delete = async (id: string): Promise<boolean> => {
    const rows = await this.db
      .delete(agentDevicePools)
      .where(and(eq(agentDevicePools.id, id), this.pools()))
      .returning({ id: agentDevicePools.id });
    return rows.length > 0;
  };

  listMembers = async (poolId: string): Promise<DevicePoolMember[]> =>
    this.db
      .select()
      .from(agentDevicePoolMembers)
      .where(and(this.members(), eq(agentDevicePoolMembers.poolId, poolId)))
      .orderBy(asc(agentDevicePoolMembers.priority), asc(agentDevicePoolMembers.createdAt));

  /**
   * Add a device to a pool, or change its priority / paused state. Refused
   * (`undefined`) when the pool or the device is outside this scope. A personal
   * pool holds the caller's personal devices; a workspace pool serves every
   * member, so only the workspace's shared devices may join: a private one
   * would route teammates onto a machine they cannot see.
   */
  setMember = async (
    poolId: string,
    deviceId: string,
    value: { paused?: boolean; priority?: number } = {},
  ): Promise<DevicePoolMember | undefined> => {
    const pool = await this.db.query.agentDevicePools.findFirst({
      where: and(eq(agentDevicePools.id, poolId), this.pools()),
    });
    if (!pool) return;
    const device = await this.db.query.devices.findFirst({
      where: and(eq(devices.id, deviceId), buildWorkspaceWhere(this.scope(), devices)),
    });
    if (!device) return;
    if (this.workspaceId && device.visibility !== 'public') return;

    const now = new Date();
    const [row] = await this.db
      .insert(agentDevicePoolMembers)
      .values(
        buildWorkspacePayload(this.scope(), {
          deviceId,
          paused: value.paused ?? false,
          poolId,
          priority: value.priority ?? 0,
        }),
      )
      .onConflictDoUpdate({
        set: {
          ...(value.paused !== undefined && { paused: value.paused }),
          ...(value.priority !== undefined && { priority: value.priority }),
          updatedAt: now,
        },
        target: [agentDevicePoolMembers.poolId, agentDevicePoolMembers.deviceId],
      })
      .returning();
    return row;
  };

  /**
   * Set the pool's priority order: the members named in `deviceIds` (device row ids) take
   * priorities 0, 1, 2… in that order, and members left out follow in their
   * current order. Ids that are not members of the pool are ignored. Returns
   * the members in their new order, or `undefined` when the pool is outside
   * this scope.
   */
  reorderMembers = async (
    poolId: string,
    deviceIds: string[],
  ): Promise<DevicePoolMember[] | undefined> => {
    const pool = await this.db.query.agentDevicePools.findFirst({
      where: and(eq(agentDevicePools.id, poolId), this.pools()),
    });
    if (!pool) return;

    return this.db.transaction(async (tx) => {
      // Locking the rows makes a concurrent reorder of the same pool wait for
      // this one and then read its result, so the later request wins.
      const members = await tx
        .select()
        .from(agentDevicePoolMembers)
        .where(and(this.members(), eq(agentDevicePoolMembers.poolId, poolId)))
        .orderBy(asc(agentDevicePoolMembers.priority), asc(agentDevicePoolMembers.createdAt))
        .for('update');
      const byDevice = new Map(members.map((m) => [m.deviceId, m]));
      const named = [...new Set(deviceIds)].filter((id) => byDevice.has(id));
      const namedSet = new Set(named);
      const order = [...named, ...members.map((m) => m.deviceId).filter((id) => !namedSet.has(id))];
      const changed = order
        .map((deviceId, priority) => ({ member: byDevice.get(deviceId)!, priority }))
        .filter(({ member, priority }) => member.priority !== priority)
        .map(({ member, priority }) => ({ id: member.id, priority }));
      if (changed.length === 0) return order.map((deviceId) => byDevice.get(deviceId)!);

      // One set-based statement, however large the pool.
      const priorityById = sql.join(
        changed.map(({ id, priority }) => sql`when ${id}::uuid then ${priority}::integer`),
        sql` `,
      );
      const updated = await tx
        .update(agentDevicePoolMembers)
        .set({
          priority: sql`case ${agentDevicePoolMembers.id} ${priorityById} end`,
          updatedAt: new Date(),
        })
        .where(
          inArray(
            agentDevicePoolMembers.id,
            changed.map(({ id }) => id),
          ),
        )
        .returning();
      const updatedById = new Map(updated.map((row) => [row.id, row]));
      return order.map((deviceId) => {
        const member = byDevice.get(deviceId)!;
        return updatedById.get(member.id) ?? member;
      });
    });
  };

  /** Remove a member by its own row id, whatever device it names. */
  removeMemberById = async (poolId: string, memberId: string): Promise<boolean> => {
    const rows = await this.db
      .delete(agentDevicePoolMembers)
      .where(
        and(
          this.members(),
          eq(agentDevicePoolMembers.poolId, poolId),
          eq(agentDevicePoolMembers.id, memberId),
        ),
      )
      .returning({ id: agentDevicePoolMembers.id });
    return rows.length > 0;
  };

  removeMember = async (poolId: string, deviceId: string): Promise<boolean> => {
    const rows = await this.db
      .delete(agentDevicePoolMembers)
      .where(
        and(
          this.members(),
          eq(agentDevicePoolMembers.poolId, poolId),
          eq(agentDevicePoolMembers.deviceId, deviceId),
        ),
      )
      .returning({ id: agentDevicePoolMembers.id });
    return rows.length > 0;
  };

  /**
   * How many device runs of this scope are in progress on each of
   * `gatewayDeviceIds` (the `heteroDeviceRoute` a dispatch records on its
   * operation), for balancing a pool's equally preferred devices. Devices
   * without a running operation are absent.
   */
  countRunningByDevice = async (gatewayDeviceIds: string[]): Promise<Map<string, number>> => {
    const result = new Map<string, number>();
    if (gatewayDeviceIds.length === 0) return result;

    const deviceIdOf = sql<string>`${agentOperations.metadata}->'heteroDeviceRoute'->>'deviceId'`;
    const rows = await this.db
      .select({ count: count(), deviceId: deviceIdOf })
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.status, 'running'),
          this.workspaceId
            ? eq(agentOperations.workspaceId, this.workspaceId)
            : and(
                eq(agentOperations.userId, this.userId),
                sql`${agentOperations.workspaceId} is null`,
              ),
          inArray(deviceIdOf, gatewayDeviceIds),
        ),
      )
      .groupBy(deviceIdOf);
    for (const row of rows) result.set(row.deviceId, Number(row.count));
    return result;
  };
}
