import type {
  SkillBindingVersionPolicy,
  SkillManifest,
  SkillResourceMeta,
  SkillVersionOrigin,
  SkillVisibility,
} from '@lobechat/types';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';

import {
  agents,
  type AgentSkillBindingItem,
  agentSkillBindings,
  agentSkills,
  type AgentSkillVersionItem,
  agentSkillVersions,
} from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import { skillTitle, withCleanTitle } from '../utils/skillTitle';
import { pruneSkillVersions } from '../utils/skillVersionRetention';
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
  /**
   * Collects the package hashes of the versions this write drops, for the
   * caller to release once it has committed (see `pruneSkillVersions`).
   */
  droppedZips?: string[];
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

/** An agent-owned skill's metadata with the agent that owns it, for cross-agent lists. */
export interface OwnedSkillWithAgent {
  agentAvatar: string | null;
  agentBackgroundColor: string | null;
  agentId: string;
  agentName: string | null;
  agentTitle: string | null;
  /** The member who created the owning agent: the sidebar's "by user" grouping. */
  agentUserId: string;
  description: string;
  id: string;
  latestVersion: number | null;
  name: string;
  /** The first-level heading of its `SKILL.md`. */
  title: string | null;
  updatedAt: Date;
}

/** Version metadata without the package, for history lists. */
export type SkillVersionSummary = Pick<
  AgentSkillVersionItem,
  'createdAt' | 'id' | 'note' | 'origin' | 'skillId' | 'version' | 'zipFileHash'
>;

/**
 * The note of a version revised several times inside one operation: every
 * reason its writes gave, oldest first, without repeating one.
 */
const mergeVersionNotes = (existing?: string | null, incoming?: string): string | null => {
  const next = incoming?.trim();
  if (!existing) return next || null;
  if (!next || existing.includes(next)) return existing;
  return `${existing} · ${next}`;
};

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

  /** An agent-owned skill by id alone, with the agent that owns it. */
  findOwnedById = async (id: string): Promise<RegistrySkill | undefined> => {
    const [row] = await this.db
      .select(skillColumns)
      .from(agentSkills)
      .where(and(this.skillScope(), eq(agentSkills.id, id), isNotNull(agentSkills.ownerAgentId)))
      .limit(1);
    return row;
  };

  /**
   * Every agent-owned skill the caller can see, across agents, with its owner:
   * the skills of the agents the caller can read. Metadata only, grouped by
   * agent (by display name), then by skill name.
   */
  listAllOwned = async (): Promise<OwnedSkillWithAgent[]> => {
    const rows = await this.db
      .select({
        agentAvatar: agents.avatar,
        agentBackgroundColor: agents.backgroundColor,
        agentId: agents.id,
        agentName: agents.name,
        agentTitle: agents.title,
        agentUserId: agents.userId,
        description: agentSkills.description,
        id: agentSkills.id,
        latestVersion: agentSkills.latestVersion,
        name: agentSkills.name,
        title: skillTitle,
        updatedAt: agentSkills.updatedAt,
      })
      .from(agentSkills)
      .innerJoin(agents, eq(agents.id, agentSkills.ownerAgentId))
      .where(and(this.skillScope(), buildWorkspaceWhere(this.ctx(), agents)))
      .orderBy(
        sql`coalesce(nullif(${agents.name}, ''), ${agents.title}) asc nulls last`,
        asc(agents.id),
        asc(agentSkills.name),
      );
    return rows.map(withCleanTitle);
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
   *
   * One operation publishes one version. A write from the same agent in the
   * same operation as the version it is based on revises that version in place
   * (package, note) instead of publishing another, so a run that rewrites a
   * skill three times on its way to the final package still leaves one version
   * behind — the number it reports is the version the operation is building,
   * not a count of calls. A pinned version is a contract with a reader and is
   * never revised; that write publishes the next one.
   */
  publishVersion = async (
    skillId: string,
    baseVersion: number,
    input: PublishVersionInput,
  ): Promise<RegistrySkill | 'stale' | undefined> =>
    this.db.transaction(async (tx) => {
      const where = and(eq(agentSkills.id, skillId), this.skillScope());
      const [current] = await tx
        .select({
          latestVersion: agentSkills.latestVersion,
          ownerAgentId: agentSkills.ownerAgentId,
        })
        .from(agentSkills)
        .where(where)
        .for('update');
      if (!current) return undefined;
      if ((current.latestVersion ?? 0) !== baseVersion) return 'stale';

      const revising = await this.revisesPublishedVersion(tx, {
        baseVersion,
        origin: input.origin,
        ownerAgentId: current.ownerAgentId,
        skillId,
      });
      const version = revising ? baseVersion : baseVersion + 1;
      const [row] = await tx
        .update(agentSkills)
        .set({
          content: input.content,
          description: input.description,
          ...(revising ? {} : { latestVersion: version }),
          manifest: input.manifest,
          resources: input.resources,
          updatedAt: new Date(),
          zipFileHash: input.zipFileHash ?? null,
        })
        .where(where)
        .returning(skillColumns);
      if (revising) await this.reviseVersion(tx, skillId, version, input);
      else await this.insertVersion(tx, skillId, version, input);
      return row;
    });

  /**
   * Whether this write belongs in the version just published instead of a new
   * one: the same agent writing again inside the same operation, on the agent's
   * own skill, and that version not pinned by a binding.
   */
  private revisesPublishedVersion = async (
    tx: Transaction,
    params: {
      baseVersion: number;
      origin?: SkillVersionOrigin;
      ownerAgentId: string | null;
      skillId: string;
    },
  ): Promise<boolean> => {
    if (!params.ownerAgentId || !params.origin?.operationId) return false;

    const [published] = await tx
      .select({ origin: agentSkillVersions.origin })
      .from(agentSkillVersions)
      .where(
        and(
          eq(agentSkillVersions.skillId, params.skillId),
          eq(agentSkillVersions.version, params.baseVersion),
        ),
      )
      .limit(1);
    if (
      published?.origin?.kind !== 'agent' ||
      published.origin.operationId !== params.origin.operationId ||
      published.origin.agentId !== params.origin.agentId
    )
      return false;

    const [pinned] = await tx
      .select({ id: agentSkillBindings.id })
      .from(agentSkillBindings)
      .where(
        and(
          eq(agentSkillBindings.skillId, params.skillId),
          eq(agentSkillBindings.pinnedVersion, params.baseVersion),
        ),
      )
      .limit(1);
    return !pinned;
  };

  /** Rewrites a version published earlier in the same operation, keeping its number. */
  private reviseVersion = async (
    tx: Transaction,
    skillId: string,
    version: number,
    input: PublishVersionInput,
  ) => {
    const [published] = await tx
      .select({ note: agentSkillVersions.note })
      .from(agentSkillVersions)
      .where(and(eq(agentSkillVersions.skillId, skillId), eq(agentSkillVersions.version, version)))
      .limit(1);

    await tx
      .update(agentSkillVersions)
      .set({
        content: input.content,
        manifest: input.manifest,
        note: mergeVersionNotes(published?.note, input.note),
        origin: input.origin ?? null,
        resources: input.resources,
        zipFileHash: input.zipFileHash ?? null,
      })
      .where(and(eq(agentSkillVersions.skillId, skillId), eq(agentSkillVersions.version, version)));
  };

  /** Writes a new version, and drops the versions past the retention limit. */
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
    const dropped = await pruneSkillVersions(tx, skillId, version);
    input.droppedZips?.push(...dropped);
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

  /**
   * Deletes one of an agent's own skills; its versions go with it (FK
   * cascade). Scoped by ownership, not the read scope, like
   * {@link syncOwnedVisibility}: the caller must already be allowed to manage
   * the agent, and may remove a skill another member's run wrote.
   */
  deleteOwned = async (agentId: string, skillId: string): Promise<RegistrySkill | undefined> => {
    const [row] = await this.db
      .delete(agentSkills)
      .where(
        and(
          eq(agentSkills.id, skillId),
          eq(agentSkills.ownerAgentId, agentId),
          this.ownershipScope(agentSkills),
        ),
      )
      .returning(skillColumns);
    return row;
  };

  /**
   * Keeps an agent's own skills at the agent's visibility. Every owned skill
   * of the agent follows, whoever wrote it and whatever its current
   * visibility, so the scope here is ownership alone — not the read scope,
   * which would hide another member's skill once it turned private. The
   * caller must already be allowed to manage the agent.
   */
  syncOwnedVisibility = async (agentId: string, visibility: SkillVisibility) => {
    await this.db
      .update(agentSkills)
      .set({ visibility })
      .where(and(eq(agentSkills.ownerAgentId, agentId), this.ownershipScope(agentSkills)));
  };

  /** The caller's library or workspace, ignoring row visibility and trash. */
  private ownershipScope = (table: typeof agentSkills | typeof agentSkillBindings) =>
    this.workspaceId
      ? eq(table.workspaceId, this.workspaceId)
      : and(eq(table.userId, this.userId), isNull(table.workspaceId));

  // ========== Versions ==========

  /** Every version a skill in scope still keeps, newest first. */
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

    // Both ends must be in the caller's scope: the agent, and a library skill
    // the caller can read. The unique key is (agent, skill) alone, so an
    // unchecked id pair could otherwise reach another scope's binding.
    const [agent] = await this.db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.id, params.agentId), buildWorkspaceWhere(this.ctx(), agents)))
      .limit(1);
    const [skill] = await this.db
      .select({ id: agentSkills.id })
      .from(agentSkills)
      .where(
        and(
          eq(agentSkills.id, params.skillId),
          isNull(agentSkills.ownerAgentId),
          this.skillScope(),
        ),
      )
      .limit(1);
    if (!agent || !skill) throw new Error('Agent or skill not found');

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
        // Only a binding in the caller's own scope is updated in place.
        where: this.ownershipScope(agentSkillBindings),
      })
      .returning();
    if (!row) throw new Error('Agent or skill not found');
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
