import type { SkillItem, SkillListItem, SkillVersionOrigin } from '@lobechat/types';
import { merge } from '@lobechat/utils';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import isEqual from 'fast-deep-equal';

import type { NewAgentSkill } from '../schemas';
import { agentSkills, agentSkillVersions } from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import { skillTitle, withCleanTitle } from '../utils/skillTitle';
import { pruneSkillVersions } from '../utils/skillVersionRetention';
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
  title: skillTitle,
};

/** What a library write records on the version it publishes. */
export interface LibraryVersionMeta {
  /**
   * Collects the package hashes of the versions this write drops, for the
   * caller to release once it has committed (see `pruneSkillVersions`).
   */
  droppedZips?: string[];
  note?: string;
  origin?: SkillVersionOrigin;
}

/** The columns a version snapshots: a write that changes none of them is not a new version. */
const PACKAGE_COLUMNS = ['content', 'manifest', 'resources', 'zipFileHash'] as const;

const packageChanged = (before: Partial<SkillItem>, after: Partial<SkillItem>) =>
  PACKAGE_COLUMNS.some((key) => !isEqual(before[key] ?? null, after[key] ?? null));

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

  /**
   * Creates a library skill at version 1. Every write that changes a library
   * skill's package publishes a version in the same transaction, as the
   * registry does for an agent's own skills (see `AgentSkillRegistryModel`),
   * so every skill in `agent_skills` has a history that matches its row.
   */
  create = async (
    data: Omit<NewAgentSkill, 'userId' | 'workspaceId'>,
    meta: LibraryVersionMeta = {},
  ): Promise<SkillItem> =>
    this.db.transaction(async (tx) => {
      const [result] = await tx
        .insert(agentSkills)
        .values(
          buildWorkspacePayload(
            { userId: this.userId, workspaceId: this.workspaceId },
            { ...data, latestVersion: 1 },
          ),
        )
        .returning(skillItemColumns);
      await this.insertVersion(tx, result, meta);
      return result;
    });

  /**
   * Snapshots `row` (already at its new `latestVersion`) as that version, and
   * drops the versions past the retention limit.
   */
  private insertVersion = async (
    tx: Transaction,
    row: SkillItem,
    { droppedZips, note, origin }: LibraryVersionMeta,
  ) => {
    await tx.insert(agentSkillVersions).values(
      buildWorkspacePayload(
        { userId: this.userId, workspaceId: this.workspaceId },
        {
          content: row.content ?? '',
          manifest: row.manifest,
          note: note ?? null,
          origin: origin ?? { kind: 'editor' as const },
          resources: row.resources ?? {},
          skillId: row.id,
          version: row.latestVersion!,
          zipFileHash: row.zipFileHash ?? null,
        },
      ),
    );
    const dropped = await pruneSkillVersions(tx, row.id, row.latestVersion!);
    droppedZips?.push(...dropped);
  };

  /** The next version number, read from the row in the statement that writes it. */
  private nextVersion = () => sql<number>`coalesce(${agentSkills.latestVersion}, 0) + 1`;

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

    return { data: data.map(withCleanTitle), total: data.length };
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

    return { data: data.map(withCleanTitle), total: data.length };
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

    return { data: data.map(withCleanTitle), total: data.length };
  };

  // ========== Update ==========

  /**
   * Updates a skill; a change to its package publishes the next version (a
   * skill written before versions existed starts at 1). A write that leaves
   * the package as it was — a rename alone — publishes none.
   */
  update = async (
    id: string,
    data: Partial<NewAgentSkill>,
    meta: LibraryVersionMeta = {},
  ): Promise<SkillItem> => {
    // Editors merge partial manifest fields. Read under a row lock so this
    // merge cannot restore a previous package after a concurrent GitHub update.
    return this.db.transaction(async (tx) => {
      const where = and(eq(agentSkills.id, id), this.scopeWhere());
      const [existing] = await tx
        .select(skillItemColumns)
        .from(agentSkills)
        .where(where)
        .for('update');
      const { latestVersion: _ignored, ...changes } = data;
      const updateData = merge(existing || {}, { ...changes, updatedAt: new Date() });
      const publishes = !!existing && packageChanged(existing, updateData);
      const [result] = await tx
        .update(agentSkills)
        .set({ ...updateData, latestVersion: publishes ? this.nextVersion() : undefined })
        .where(where)
        .returning(skillItemColumns);
      if (result && publishes) await this.insertVersion(tx, result, meta);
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

  /**
   * Replaces an imported skill's package with a fresh import, unless the row
   * changed since `existing` was read; a changed package publishes a version.
   */
  replaceImportedSkill = async (
    existing: SkillItem,
    data: Partial<NewAgentSkill>,
    meta: LibraryVersionMeta = { origin: { kind: 'import' } },
  ) =>
    this.db.transaction(async (tx) => {
      const { latestVersion: _ignored, ...changes } = data;
      const publishes = packageChanged(existing, { ...existing, ...changes });
      const [row] = await tx
        .update(agentSkills)
        .set({
          ...changes,
          latestVersion: publishes ? this.nextVersion() : undefined,
          updatedAt: new Date(),
        })
        .where(
          and(
            this.scopeWhere(),
            eq(agentSkills.id, existing.id),
            sql`date_trunc('milliseconds', ${agentSkills.updatedAt}) = ${existing.updatedAt.toISOString()}::timestamptz`,
          ),
        )
        .returning(skillItemColumns);
      if (row && publishes) await this.insertVersion(tx, row, meta);
      return row;
    });

  // ========== Delete ==========

  /**
   * Deletes one skill in the caller's scope. Returns its identifier so a caller can tidy what
   * referenced it (see `AgentSkillDeletionRepository`).
   */
  delete = async (id: string): Promise<{ identifier?: string; success: boolean }> => {
    const [deleted] = await this.db
      .delete(agentSkills)
      .where(and(eq(agentSkills.id, id), this.scopeWhere()))
      .returning({ identifier: agentSkills.identifier });

    return deleted ? { identifier: deleted.identifier, success: true } : { success: false };
  };

  /**
   * Whether the library still holds a skill with this identifier: any row of the workspace, or of
   * the personal library outside one, whatever its visibility, owner agent or trash state, since a
   * skill that can still come back keeps the agents' settings for it.
   */
  existsInLibrary = async (identifier: string): Promise<boolean> => {
    const workspaceId = normalizeWorkspaceId(this.workspaceId);
    const [row] = await this.db
      .select({ id: agentSkills.id })
      .from(agentSkills)
      .where(
        and(
          eq(agentSkills.identifier, identifier),
          workspaceId
            ? eq(agentSkills.workspaceId, workspaceId)
            : and(isNull(agentSkills.workspaceId), eq(agentSkills.userId, this.userId)),
        ),
      )
      .limit(1);
    return !!row;
  };
}
