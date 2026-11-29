import { and, asc, eq, inArray } from 'drizzle-orm';

import type { AgentAccountPoolItem, AgentAccountPoolMemberItem } from '../schemas';
import { agentAccountPoolMembers, agentAccountPools, agentProviderAccounts } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';

export interface AgentAccountPoolWithMembers extends AgentAccountPoolItem {
  members: AgentAccountPoolMemberItem[];
}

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
  list = async (): Promise<AgentAccountPoolWithMembers[]> => {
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

  findById = async (id: string): Promise<AgentAccountPoolWithMembers | null> => {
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
  }): Promise<AgentAccountPoolItem> => {
    const [row] = await this.db
      .insert(agentAccountPools)
      .values(buildWorkspacePayload(this.scope(), params))
      .returning();
    return row;
  };

  update = async (
    id: string,
    value: { description?: string | null; name?: string },
  ): Promise<AgentAccountPoolItem | undefined> => {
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

  listMembers = async (poolId: string): Promise<AgentAccountPoolMemberItem[]> =>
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
  ): Promise<AgentAccountPoolMemberItem | undefined> => {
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
