import type {
  AccountPool,
  AccountPoolBindings,
  AccountPoolMember,
  AccountPoolWithMembers,
} from '@lobechat/types';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import {
  agentAccountPoolMembers,
  agentAccountPools,
  agentProviderAccounts,
  agents,
} from '../schemas';
import type { LobeChatDatabase } from '../type';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';

/**
 * Account pools of one scope: a workspace's pools are shared by every member
 * (the creator column is attribution only), a personal pool belongs to its
 * user. Who may change a pool is the router's call (workspace admins); the
 * model only scopes rows.
 */
export class AgentAccountPoolModel {
  private userId: string;
  private db: LobeChatDatabase;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
  }

  private scope = () => ({ userId: this.userId, workspaceId: this.workspaceId });

  private pools = () => buildWorkspaceWhere(this.scope(), agentAccountPools);

  private members = () => buildWorkspaceWhere(this.scope(), agentAccountPoolMembers);

  /** Every pool of the scope with its members, members ordered by priority. */
  list = async (): Promise<AccountPoolWithMembers[]> => {
    const pools = await this.db
      .select()
      .from(agentAccountPools)
      .where(this.pools())
      .orderBy(asc(agentAccountPools.createdAt));
    if (pools.length === 0) return [];

    const members = await this.db
      .select()
      .from(agentAccountPoolMembers)
      .where(
        and(
          this.members(),
          inArray(
            agentAccountPoolMembers.poolId,
            pools.map((p) => p.id),
          ),
        ),
      )
      .orderBy(asc(agentAccountPoolMembers.priority), asc(agentAccountPoolMembers.createdAt));

    return pools.map((pool) => ({
      ...pool,
      members: members.filter((m) => m.poolId === pool.id),
    }));
  };

  /**
   * The agents of this scope bound to each of `poolIds` (their
   * `agencyConfig.accountPoolId`), keyed by pool id. In a workspace an agent
   * private to another member is only counted, never named.
   */
  listBindings = async (poolIds: string[]): Promise<Record<string, AccountPoolBindings>> => {
    const result: Record<string, AccountPoolBindings> = Object.fromEntries(
      poolIds.map((id) => [id, { agents: [], hiddenCount: 0 }]),
    );
    if (poolIds.length === 0) return result;

    const poolIdOf = sql<string>`${agents.agencyConfig}->>'accountPoolId'`;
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

  findById = async (id: string): Promise<AccountPoolWithMembers | null> => {
    const pool = await this.db.query.agentAccountPools.findFirst({
      where: and(eq(agentAccountPools.id, id), this.pools()),
    });
    if (!pool) return null;
    return { ...pool, members: await this.listMembers(id) };
  };

  create = async (params: {
    description?: string | null;
    name: string;
    provider: string;
  }): Promise<AccountPool> => {
    const [row] = await this.db
      .insert(agentAccountPools)
      .values(buildWorkspacePayload(this.scope(), params))
      .returning();
    return row;
  };

  update = async (
    id: string,
    value: { description?: string | null; name?: string },
  ): Promise<AccountPool | undefined> => {
    const [row] = await this.db
      .update(agentAccountPools)
      .set({ ...value, updatedAt: new Date() })
      .where(and(eq(agentAccountPools.id, id), this.pools()))
      .returning();
    return row;
  };

  delete = async (id: string): Promise<boolean> => {
    const rows = await this.db
      .delete(agentAccountPools)
      .where(and(eq(agentAccountPools.id, id), this.pools()))
      .returning({ id: agentAccountPools.id });
    return rows.length > 0;
  };

  listMembers = async (poolId: string): Promise<AccountPoolMember[]> =>
    this.db
      .select()
      .from(agentAccountPoolMembers)
      .where(and(this.members(), eq(agentAccountPoolMembers.poolId, poolId)))
      .orderBy(asc(agentAccountPoolMembers.priority), asc(agentAccountPoolMembers.createdAt));

  /**
   * Add an account to a pool, or change its priority / paused state. Refused
   * (`undefined`) when the pool or the account is outside this scope, or the
   * account belongs to another provider than the pool.
   */
  setMember = async (
    poolId: string,
    accountId: string,
    value: { paused?: boolean; priority?: number } = {},
  ): Promise<AccountPoolMember | undefined> => {
    const pool = await this.db.query.agentAccountPools.findFirst({
      where: and(eq(agentAccountPools.id, poolId), this.pools()),
    });
    if (!pool) return;
    const account = await this.db.query.agentProviderAccounts.findFirst({
      where: and(
        eq(agentProviderAccounts.id, accountId),
        buildWorkspaceWhere(this.scope(), agentProviderAccounts),
      ),
    });
    if (!account || account.provider !== pool.provider) return;
    // A workspace pool serves every member, so only a shared account may join:
    // a private one would route teammates onto a login they cannot see.
    if (this.workspaceId && account.visibility !== 'public') return;

    const now = new Date();
    const [row] = await this.db
      .insert(agentAccountPoolMembers)
      .values(
        buildWorkspacePayload(this.scope(), {
          accountId,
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
        target: [agentAccountPoolMembers.poolId, agentAccountPoolMembers.accountId],
      })
      .returning();
    return row;
  };

  /**
   * Set the pool's priority order: the members named in `accountIds` take
   * priorities 0, 1, 2… in that order, and members left out follow in their
   * current order. Ids that are not members of the pool are ignored. Returns
   * the members in their new order, or `undefined` when the pool is outside
   * this scope.
   */
  reorderMembers = async (
    poolId: string,
    accountIds: string[],
  ): Promise<AccountPoolMember[] | undefined> => {
    const pool = await this.db.query.agentAccountPools.findFirst({
      where: and(eq(agentAccountPools.id, poolId), this.pools()),
    });
    if (!pool) return;

    return this.db.transaction(async (tx) => {
      // Locking the rows makes a concurrent reorder of the same pool wait for
      // this one and then read its result, so the later request wins.
      const members = await tx
        .select()
        .from(agentAccountPoolMembers)
        .where(and(this.members(), eq(agentAccountPoolMembers.poolId, poolId)))
        .orderBy(asc(agentAccountPoolMembers.priority), asc(agentAccountPoolMembers.createdAt))
        .for('update');
      const byAccount = new Map(members.map((m) => [m.accountId, m]));
      const named = [...new Set(accountIds)].filter((id) => byAccount.has(id));
      const namedSet = new Set(named);
      const order = [
        ...named,
        ...members.map((m) => m.accountId).filter((id) => !namedSet.has(id)),
      ];
      const changed = order
        .map((accountId, priority) => ({ member: byAccount.get(accountId)!, priority }))
        .filter(({ member, priority }) => member.priority !== priority)
        .map(({ member, priority }) => ({ id: member.id, priority }));
      if (changed.length === 0) return order.map((accountId) => byAccount.get(accountId)!);

      // One set-based statement, however large the pool.
      const priorityById = sql.join(
        changed.map(({ id, priority }) => sql`when ${id}::uuid then ${priority}::integer`),
        sql` `,
      );
      const updated = await tx
        .update(agentAccountPoolMembers)
        .set({
          priority: sql`case ${agentAccountPoolMembers.id} ${priorityById} end`,
          updatedAt: new Date(),
        })
        .where(
          inArray(
            agentAccountPoolMembers.id,
            changed.map(({ id }) => id),
          ),
        )
        .returning();
      const updatedById = new Map(updated.map((row) => [row.id, row]));
      return order.map((accountId) => {
        const member = byAccount.get(accountId)!;
        return updatedById.get(member.id) ?? member;
      });
    });
  };

  removeMember = async (poolId: string, accountId: string): Promise<boolean> => {
    const rows = await this.db
      .delete(agentAccountPoolMembers)
      .where(
        and(
          this.members(),
          eq(agentAccountPoolMembers.poolId, poolId),
          eq(agentAccountPoolMembers.accountId, accountId),
        ),
      )
      .returning({ id: agentAccountPoolMembers.id });
    return rows.length > 0;
  };
}
