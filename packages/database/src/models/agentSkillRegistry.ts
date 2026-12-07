import type {
  SkillBindingVersionPolicy,
  SkillManifest,
  SkillResourceMeta,
  SkillVersionOrigin,
  SkillVisibility,
} from '@lobechat/types';
import { and, asc, desc, eq, sql } from 'drizzle-orm';

import {
  type AgentSkillBindingItem,
  agentSkillBindings,
  agentSkills,
  type AgentSkillVersionItem,
  agentSkillVersions,
} from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';

/** One published package: what a version snapshots and the skill row mirrors. */
export interface SkillPackage {
  /** `SKILL.md` body, without frontmatter. */
  content: string;
  description: string;
  manifest: SkillManifest;
  /** Files beside `SKILL.md`: Record<VirtualPath, SkillResourceMeta>. */
  resources: Record<string, SkillResourceMeta>;
  /** The zipped package (CAS, `global_files`). */
  zipFileHash?: string | null;
}

export interface PublishVersionInput extends SkillPackage {
  note?: string;
  origin?: SkillVersionOrigin;
}

export interface CreateOwnedSkillInput extends PublishVersionInput {
  agentId: string;
  identifier: string;
  name: string;
  visibility: SkillVisibility;
}

const skillColumns = {
  content: agentSkills.content,
  createdAt: agentSkills.createdAt,
  description: agentSkills.description,
  id: agentSkills.id,
  identifier: agentSkills.identifier,
  latestVersion: agentSkills.latestVersion,
  manifest: agentSkills.manifest,
  name: agentSkills.name,
  ownerAgentId: agentSkills.ownerAgentId,
  resources: agentSkills.resources,
  source: agentSkills.source,
  updatedAt: agentSkills.updatedAt,
  userId: agentSkills.userId,
  visibility: agentSkills.visibility,
  zipFileHash: agentSkills.zipFileHash,
};

export type RegistrySkill = {
  [K in keyof typeof skillColumns]: (typeof agentSkills.$inferSelect)[K];
};

/** Version metadata without the package, for history lists. */
export type SkillVersionSummary = Pick<
  AgentSkillVersionItem,
  'createdAt' | 'id' | 'note' | 'origin' | 'skillId' | 'version' | 'zipFileHash'
>;

/**
 * Writes of the skill registry that `AgentSkillModel` (the library reader)
 * does not cover: an agent's own skills, published versions and bindings.
 *
 * Every write that changes a skill's package publishes a version in the same
 * transaction, and keeps the skill row's current-content columns (`content`,
 * `resources`, `zip_file_hash`, `manifest`) equal to the latest version, so the
 * readers that predate versions — activation, references, script execution —
 * keep reading the row.
 */
export class AgentSkillRegistryModel {
  private db: LobeChatDatabase;
  private userId: string;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
  }

  private ctx = () => ({ userId: this.userId, workspaceId: this.workspaceId });

  private skillScope = () => buildWorkspaceWhere(this.ctx(), agentSkills);

  private ownedWhere = (agentId: string) =>
    and(this.skillScope(), eq(agentSkills.ownerAgentId, agentId));

  // ========== Agent-owned skills ==========

  /** The agent's own skills, by name. */
  listOwned = async (agentId: string): Promise<RegistrySkill[]> =>
    this.db
      .select(skillColumns)
      .from(agentSkills)
      .where(this.ownedWhere(agentId))
      .orderBy(asc(agentSkills.name));

  /** One of the agent's own skills, by id or by (case-insensitive) name. */
  findOwned = async (
    agentId: string,
    target: { id?: string; name?: string },
  ): Promise<RegistrySkill | undefined> => {
    if (!target.id && !target.name) return undefined;
    const [row] = await this.db
      .select(skillColumns)
      .from(agentSkills)
      .where(
        and(
          this.ownedWhere(agentId),
          target.id
            ? eq(agentSkills.id, target.id)
            : sql`lower(${agentSkills.name}) = ${target.name!.toLowerCase()}`,
        ),
      )
      .limit(1);
    return row;
  };

  /** Creates an agent's own skill at version 1. */
  createOwned = async (input: CreateOwnedSkillInput): Promise<RegistrySkill> =>
    this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(agentSkills)
        .values(
          buildWorkspacePayload(this.ctx(), {
            content: input.content,
            description: input.description,
            identifier: input.identifier,
            latestVersion: 1,
            manifest: input.manifest,
            name: input.name,
            ownerAgentId: input.agentId,
            resources: input.resources,
            source: 'user' as const,
            visibility: input.visibility,
            zipFileHash: input.zipFileHash ?? null,
          }),
        )
        .returning(skillColumns);
      await this.insertVersion(tx, row.id, 1, input);
      return row;
    });

  /**
   * Publishes the next version of a skill the caller can write, built from
   * `baseVersion`. Returns `'stale'` when another write published since
   * `baseVersion`, and undefined when the skill is not in the caller's scope.
   * A skill written before versions existed has no version: its base is 0.
   */
  publishVersion = async (
    skillId: string,
    baseVersion: number,
    input: PublishVersionInput,
  ): Promise<RegistrySkill | 'stale' | undefined> =>
    this.db.transaction(async (tx) => {
      const where = and(eq(agentSkills.id, skillId), this.skillScope());
      const [current] = await tx
        .select({ latestVersion: agentSkills.latestVersion })
        .from(agentSkills)
        .where(where)
        .for('update');
      if (!current) return undefined;
      if ((current.latestVersion ?? 0) !== baseVersion) return 'stale';

      const version = baseVersion + 1;
      const [row] = await tx
        .update(agentSkills)
        .set({
          content: input.content,
          description: input.description,
          latestVersion: version,
          manifest: input.manifest,
          resources: input.resources,
          updatedAt: new Date(),
          zipFileHash: input.zipFileHash ?? null,
        })
        .where(where)
        .returning(skillColumns);
      await this.insertVersion(tx, skillId, version, input);
      return row;
    });

  private insertVersion = async (
    tx: Transaction,
    skillId: string,
    version: number,
    input: PublishVersionInput,
  ) => {
    await tx.insert(agentSkillVersions).values(
      buildWorkspacePayload(this.ctx(), {
        content: input.content,
        manifest: input.manifest,
        note: input.note ?? null,
        origin: input.origin ?? null,
        resources: input.resources,
        skillId,
        version,
        zipFileHash: input.zipFileHash ?? null,
      }),
    );
  };

  /**
   * Moves an agent's own skill into the library with `visibility`, and binds it
   * back to that agent (following `latest`), so the agent keeps using it.
   */
  promoteToLibrary = async (
    agentId: string,
    skillId: string,
    visibility: SkillVisibility,
  ): Promise<RegistrySkill | undefined> =>
    this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(agentSkills)
        .set({ ownerAgentId: null, updatedAt: new Date(), visibility })
        .where(and(eq(agentSkills.id, skillId), this.ownedWhere(agentId)))
        .returning(skillColumns);
      if (!row) return undefined;
      await tx
        .insert(agentSkillBindings)
        .values(buildWorkspacePayload(this.ctx(), { agentId, skillId }))
        .onConflictDoNothing();
      return row;
    });

  /** Keeps an agent's own skills at the agent's visibility. */
  syncOwnedVisibility = async (agentId: string, visibility: SkillVisibility) => {
    await this.db.update(agentSkills).set({ visibility }).where(this.ownedWhere(agentId));
  };

  // ========== Versions ==========

  /** Every version of a skill in scope, newest first. */
  listVersions = async (skillId: string): Promise<SkillVersionSummary[]> =>
    this.db
      .select({
        createdAt: agentSkillVersions.createdAt,
        id: agentSkillVersions.id,
        note: agentSkillVersions.note,
        origin: agentSkillVersions.origin,
        skillId: agentSkillVersions.skillId,
        version: agentSkillVersions.version,
        zipFileHash: agentSkillVersions.zipFileHash,
      })
      .from(agentSkillVersions)
      .innerJoin(agentSkills, eq(agentSkills.id, agentSkillVersions.skillId))
      .where(and(eq(agentSkillVersions.skillId, skillId), this.skillScope()))
      .orderBy(desc(agentSkillVersions.version));

  /** One version's full package. */
  findVersion = async (
    skillId: string,
    version: number,
  ): Promise<AgentSkillVersionItem | undefined> => {
    const [row] = await this.db
      .select({ version: agentSkillVersions })
      .from(agentSkillVersions)
      .innerJoin(agentSkills, eq(agentSkills.id, agentSkillVersions.skillId))
      .where(
        and(
          eq(agentSkillVersions.skillId, skillId),
          eq(agentSkillVersions.version, version),
          this.skillScope(),
        ),
      )
      .limit(1);
    return row?.version;
  };

  // ========== Bindings ==========

  /** Binds a library skill to an agent, or updates the binding's version policy. */
  bind = async (params: {
    agentId: string;
    pinnedVersion?: number | null;
    skillId: string;
    versionPolicy?: SkillBindingVersionPolicy;
  }): Promise<AgentSkillBindingItem> => {
    const versionPolicy = params.versionPolicy ?? 'latest';
    const pinnedVersion = versionPolicy === 'pinned' ? (params.pinnedVersion ?? null) : null;
    if (versionPolicy === 'pinned' && pinnedVersion === null)
      throw new Error('A pinned binding needs a version');

    const [row] = await this.db
      .insert(agentSkillBindings)
      .values(
        buildWorkspacePayload(this.ctx(), {
          agentId: params.agentId,
          pinnedVersion,
          skillId: params.skillId,
          versionPolicy,
        }),
      )
      .onConflictDoUpdate({
        set: { pinnedVersion, updatedAt: new Date(), versionPolicy },
        target: [agentSkillBindings.agentId, agentSkillBindings.skillId],
      })
      .returning();
    return row;
  };

  unbind = async (agentId: string, skillId: string): Promise<boolean> => {
    const removed = await this.db
      .delete(agentSkillBindings)
      .where(
        and(
          eq(agentSkillBindings.agentId, agentId),
          eq(agentSkillBindings.skillId, skillId),
          buildWorkspaceWhere(this.ctx(), agentSkillBindings),
        ),
      )
      .returning({ id: agentSkillBindings.id });
    return removed.length > 0;
  };

  /** The agent's bindings. */
  listBindings = async (agentId: string): Promise<AgentSkillBindingItem[]> =>
    this.db
      .select()
      .from(agentSkillBindings)
      .where(
        and(
          eq(agentSkillBindings.agentId, agentId),
          buildWorkspaceWhere(this.ctx(), agentSkillBindings),
        ),
      );
}
