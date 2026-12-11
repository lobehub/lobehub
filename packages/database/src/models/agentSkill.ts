import type { SkillItem, SkillListItem } from '@lobechat/types';
import { merge } from '@lobechat/utils';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import type { NewAgentSkill } from '../schemas';
import { agents, agentSkills } from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import {
  buildWorkspacePayload,
  buildWorkspaceWhere,
  normalizeWorkspaceId,
} from '../utils/workspace';

const skillItemColumns = {
  content: agentSkills.content,
  createdAt: agentSkills.createdAt,
  description: agentSkills.description,
  editorData: agentSkills.editorData,
  id: agentSkills.id,
  identifier: agentSkills.identifier,
  manifest: agentSkills.manifest,
  name: agentSkills.name,
  resources: agentSkills.resources,
  source: agentSkills.source,
  updatedAt: agentSkills.updatedAt,
  upstream: agentSkills.upstream,
  // Creator attribution — row-level ownership checks in workspace mode.
  userId: agentSkills.userId,
  zipFileHash: agentSkills.zipFileHash,
  latestVersion: agentSkills.latestVersion,
  ownerAgentId: agentSkills.ownerAgentId,
  visibility: agentSkills.visibility,
};

const skillListColumns = {
  createdAt: agentSkills.createdAt,
  description: agentSkills.description,
  id: agentSkills.id,
  identifier: agentSkills.identifier,
  manifest: agentSkills.manifest,
  name: agentSkills.name,
  source: agentSkills.source,
  updatedAt: agentSkills.updatedAt,
  upstream: agentSkills.upstream,
  // Creator attribution — row-level ownership checks in workspace mode.
  userId: agentSkills.userId,
  zipFileHash: agentSkills.zipFileHash,
  latestVersion: agentSkills.latestVersion,
  ownerAgentId: agentSkills.ownerAgentId,
  visibility: agentSkills.visibility,
};

/**
 * The skill registry's `agent_skills` rows, as one library sees them.
 *
 * Rows come in two kinds (see `schemas/agentSkill.ts`): library skills
 * (`owner_agent_id` null) and skills one agent owns. Without `agentId` the
 * model reads the library alone — the skills page, the CLI, the OpenAPI —
 * so an agent's own skills never leak into it. With `agentId` it reads the
 * library plus that agent's own skills, which is what a run of that agent may
 * load; a name both define resolves to the agent's own skill.
 */
export class AgentSkillModel {
  private userId: string;
  private workspaceId?: string;
  private agentId?: string;
  private db: LobeChatDatabase;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string, agentId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.agentId = agentId;
  }

  private ownerWhere = () =>
    this.agentId
      ? or(isNull(agentSkills.ownerAgentId), eq(agentSkills.ownerAgentId, this.agentId))
      : isNull(agentSkills.ownerAgentId);

  private scopeWhere = () =>
    and(
      buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, agentSkills),
      this.ownerWhere(),
    );

  /** The agent's own skill first when it shares a name with a library skill. */
  private ownFirst = () => sql`${agentSkills.ownerAgentId} IS NULL`;

  // ========== Create ==========

  create = async (data: Omit<NewAgentSkill, 'userId' | 'workspaceId'>): Promise<SkillItem> => {
    const [result] = await this.db
      .insert(agentSkills)
      .values(buildWorkspacePayload({ userId: this.userId, workspaceId: this.workspaceId }, data))
      .returning(skillItemColumns);
    return result;
  };

  // ========== Read ==========

  findById = async (id: string): Promise<SkillItem | undefined> => {
    const [result] = await this.db
      .select(skillItemColumns)
      .from(agentSkills)
      .where(and(eq(agentSkills.id, id), this.scopeWhere()))
      .limit(1);
    return result;
  };

  findByIdentifier = async (identifier: string): Promise<SkillItem | undefined> => {
    const [result] = await this.db
      .select(skillItemColumns)
      .from(agentSkills)
      .where(and(eq(agentSkills.identifier, identifier), this.scopeWhere()))
      .orderBy(asc(this.ownFirst()))
      .limit(1);
    return result;
  };

  findGitHubInstalls = async (): Promise<SkillItem[]> =>
    this.db
      .select(skillItemColumns)
      .from(agentSkills)
      .where(
        and(
          this.scopeWhere(),
          or(
            isNotNull(agentSkills.upstream),
            and(
              eq(agentSkills.source, 'market'),
              sql`COALESCE(${agentSkills.manifest}->>'sourceUrl', '') <> ''`,
            ),
          ),
        ),
      );

  findImportMatches = async (identifiers: string[], names: string[]): Promise<SkillItem[]> =>
    this.db
      .select(skillItemColumns)
      .from(agentSkills)
      .where(
        and(
          this.scopeWhere(),
          or(
            inArray(agentSkills.identifier, identifiers),
            inArray(
              sql`lower(${agentSkills.name})`,
              names.map((name) => name.toLowerCase()),
            ),
          ),
        ),
      );

  findByName = async (name: string): Promise<SkillItem | undefined> => {
    const [result] = await this.db
      .select(skillItemColumns)
      .from(agentSkills)
      .where(and(sql`lower(${agentSkills.name}) = ${name.toLowerCase()}`, this.scopeWhere()))
      .orderBy(asc(this.ownFirst()))
      .limit(1);
    return result;
  };

  findAll = async (): Promise<{ data: SkillListItem[]; total: number }> => {
    const data = await this.db
      .select(skillListColumns)
      .from(agentSkills)
      .where(this.scopeWhere())
      .orderBy(desc(agentSkills.updatedAt));

    return { data, total: data.length };
  };

  findByIds = async (ids: string[]): Promise<SkillItem[]> => {
    if (ids.length === 0) return [];
    return this.db
      .select(skillItemColumns)
      .from(agentSkills)
      .where(and(inArray(agentSkills.id, ids), this.scopeWhere()));
  };

  listBySource = async (
    source: 'builtin' | 'market' | 'user',
  ): Promise<{ data: SkillListItem[]; total: number }> => {
    const data = await this.db
      .select(skillListColumns)
      .from(agentSkills)
      .where(and(eq(agentSkills.source, source), this.scopeWhere()))
      .orderBy(desc(agentSkills.updatedAt));

    return { data, total: data.length };
  };

  search = async (query: string): Promise<{ data: SkillListItem[]; total: number }> => {
    const data = await this.db
      .select(skillListColumns)
      .from(agentSkills)
      .where(
        and(
          this.scopeWhere(),
          or(ilike(agentSkills.name, `%${query}%`), ilike(agentSkills.description, `%${query}%`)),
        ),
      )
      .orderBy(desc(agentSkills.updatedAt));

    return { data, total: data.length };
  };

  // ========== Update ==========

  update = async (id: string, data: Partial<NewAgentSkill>): Promise<SkillItem> => {
    // Editors merge partial manifest fields. Read under a row lock so this
    // merge cannot restore a previous package after a concurrent GitHub update.
    return this.db.transaction(async (tx) => {
      const where = and(eq(agentSkills.id, id), this.scopeWhere());
      const [existing] = await tx
        .select(skillItemColumns)
        .from(agentSkills)
        .where(where)
        .for('update');
      const updateData = merge(existing || {}, { ...data, updatedAt: new Date() });
      const [result] = await tx
        .update(agentSkills)
        .set(updateData)
        .where(where)
        .returning(skillItemColumns);
      return result;
    });
  };

  // Serialize GitHub create/name decisions within a library. Only final row
  // writes take this lock; archive downloads and object uploads run outside it.
  withImportLock = <T>(write: (model: AgentSkillModel) => Promise<T>) =>
    this.db.transaction(async (tx) => {
      const scope = this.workspaceId ? `workspace:${this.workspaceId}` : `user:${this.userId}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'skill-import:' + scope}))`);
      return write(new AgentSkillModel(tx, this.userId, this.workspaceId, this.agentId));
    });

  replaceImportedSkill = async (existing: SkillItem, data: Partial<NewAgentSkill>) => {
    const [row] = await this.db
      .update(agentSkills)
      .set({ ...data, updatedAt: new Date() })
      .where(
        and(
          this.scopeWhere(),
          eq(agentSkills.id, existing.id),
          sql`date_trunc('milliseconds', ${agentSkills.updatedAt}) = ${existing.updatedAt.toISOString()}::timestamptz`,
        ),
      )
      .returning(skillItemColumns);
    return row;
  };

  // ========== Delete ==========

  /**
   * Deleting a skill also clears every agent's setting for it once no skill with that identifier is
   * left in the library's scope, so a later install starts from the default instead of switching
   * itself back on where it was enabled before. A workspace can hold several members' copies of one
   * market skill; while one remains, the agents keep their settings.
   */
  delete = async (id: string): Promise<{ success: boolean }> =>
    this.db.transaction(async (tx) => {
      const [deleted] = await tx
        .delete(agentSkills)
        .where(and(eq(agentSkills.id, id), this.scopeWhere()))
        .returning({ identifier: agentSkills.identifier });
      if (!deleted) return { success: false };

      await this.clearAgentSettings(tx, deleted.identifier);
      return { success: true };
    });

  private clearAgentSettings = async (tx: Transaction, identifier: string) => {
    const workspaceId = normalizeWorkspaceId(this.workspaceId);
    // Every row of the library, whatever its visibility or owner agent: while any copy with this
    // identifier remains, the agents keep their settings for it.
    const inScope = (table: typeof agents | typeof agentSkills) =>
      workspaceId
        ? eq(table.workspaceId, workspaceId)
        : and(isNull(table.workspaceId), eq(table.userId, this.userId));

    const [remaining] = await tx
      .select({ id: agentSkills.id })
      .from(agentSkills)
      .where(and(eq(agentSkills.identifier, identifier), inScope(agentSkills)))
      .limit(1);
    if (remaining) return;

    // An entry is the bare identifier (legacy) or `{ identifier, mode }`.
    const entryIdentifier = sql`coalesce(entry ->> 'identifier', entry #>> '{}')`;
    await tx
      .update(agents)
      .set({
        plugins: sql`coalesce(
          (select jsonb_agg(entry) from jsonb_array_elements(${agents.plugins}) entry
            where ${entryIdentifier} is distinct from ${identifier}),
          '[]'::jsonb)`,
        // Clearing a reference is not an edit of the agent: keep its place in recent lists.
        updatedAt: sql`${agents.updatedAt}`,
      })
      .where(
        and(
          inScope(agents),
          sql`case when jsonb_typeof(${agents.plugins}) = 'array' then exists (
            select 1 from jsonb_array_elements(${agents.plugins}) entry
            where ${entryIdentifier} = ${identifier}) else false end`,
        ),
      );
  };
}
