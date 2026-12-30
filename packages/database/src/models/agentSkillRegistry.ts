import {
  agentDisplayName,
  type AgentPluginEntry,
  getDisabledPluginIds,
  getLibrarySkillMode,
  isLiveAgentShareVisibility,
  parsePluginEntry,
  type SkillBindingVersionPolicy,
  type SkillForkSource,
  type SkillManifest,
  type SkillResourceMeta,
  type SkillVersionOrigin,
  type SkillVisibility,
} from '@lobechat/types';
import { and, asc, desc, eq, isNotNull, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  agents,
  agentShares,
  type AgentSkillBindingItem,
  agentSkillBindings,
  agentSkills,
  type AgentSkillVersionItem,
  agentSkillVersions,
} from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import { skillTitle, withCleanTitle } from '../utils/skillTitle';
import { pruneSkillVersions } from '../utils/skillVersionRetention';
import { notTrashed } from '../utils/softDelete';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';
import { carriesPlugin } from './agent/plugins';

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
  /** Why this version exists, for whoever changes the skill next. */
  note?: string;
  origin?: SkillVersionOrigin;
  /** What changed for the user, shown in the version history. Kept in `origin`. */
  summary?: string;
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

/** An agent that uses the skill, as the caller may see it. */
export interface SkillUserAgent {
  avatar: string | null;
  backgroundColor: string | null;
  id: string;
  name: string;
  /** Off for the agent itself; only the visitors of its share still use it. */
  visitorsOnly: boolean;
}

/**
 * Why a library skill cannot become one agent's own:
 * - `in-use`: other agents have it on, or their live share opens it to visitors,
 *   and would lose it. `hidden` counts the ones the caller cannot see (other
 *   members' private agents).
 * - `name-taken`: the agent already owns a skill of this name.
 * - `other-member`: the agent is private and the skill was added by someone
 *   else. The row would turn private to its creator, so not even the agent
 *   could read it.
 */
export type SkillMoveBlocker =
  | { agents: SkillUserAgent[]; hidden: number; kind: 'in-use' }
  | { kind: 'name-taken' }
  | { kind: 'other-member' };

/** What decides whether a library skill can move; `userId` is who added it. */
export interface MovableSkill {
  identifier: string;
  name: string;
  userId?: string | null;
}

export interface MoveToAgentParams {
  agentId: string;
  /** The identifier it takes as the agent's own skill. */
  identifier: (name: string) => string;
  skillId: string;
  /** The agent's visibility, which its own skills mirror. */
  visibility: SkillVisibility;
}

/** Version metadata without the package, for history lists. */
export type SkillVersionSummary = Pick<
  AgentSkillVersionItem,
  'createdAt' | 'id' | 'note' | 'origin' | 'skillId' | 'version' | 'zipFileHash'
> & { summary: string | null };

/**
 * The note or summary of a version revised several times inside one operation: every
 * reason its writes gave, oldest first, without repeating one.
 */
const mergeVersionText = (existing?: string | null, incoming?: string): string | null => {
  const next = incoming?.trim();
  if (!existing) return next || null;
  if (!next || existing.includes(next)) return existing;
  return `${existing} · ${next}`;
};

/** The origin a version is stored with: a summary without one came from no agent or person. */
const withSummary = (
  origin?: SkillVersionOrigin | null,
  summary?: string | null,
): SkillVersionOrigin | null => {
  if (!summary) return origin ?? null;
  return { ...(origin ?? { kind: 'system' }), summary };
};

const isEntryOf = (entry: AgentPluginEntry, identifier: string) =>
  parsePluginEntry(entry).identifier === identifier;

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
   * (package, note, summary) instead of publishing another, so a run that rewrites a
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
      .select({ note: agentSkillVersions.note, origin: agentSkillVersions.origin })
      .from(agentSkillVersions)
      .where(and(eq(agentSkillVersions.skillId, skillId), eq(agentSkillVersions.version, version)))
      .limit(1);

    await tx
      .update(agentSkillVersions)
      .set({
        content: input.content,
        manifest: input.manifest,
        note: mergeVersionText(published?.note, input.note),
        origin: withSummary(
          input.origin,
          mergeVersionText(published?.origin?.summary, input.summary),
        ),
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
        origin: withSummary(input.origin, input.summary),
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
   * Moves an agent's own skill into the library with `visibility`, and turns it
   * on for that agent (following `latest`), so the agent keeps using it. One
   * that came from the library takes its identifier there back.
   */
  promoteToLibrary = async (
    agentId: string,
    skillId: string,
    visibility: SkillVisibility,
  ): Promise<RegistrySkill | undefined> =>
    this.db.transaction(async (tx) => {
      const where = and(eq(agentSkills.id, skillId), this.ownedWhere(agentId));
      const [owned] = await tx
        .select({ forkedFrom: agentSkills.forkedFrom, identifier: agentSkills.identifier })
        .from(agentSkills)
        .where(where)
        .for('update');
      if (!owned) return undefined;

      const origin = owned.forkedFrom?.kind === 'library' ? owned.forkedFrom : undefined;
      const [row] = await tx
        .update(agentSkills)
        .set({
          ...(origin && { forkedFrom: origin.previous ?? null, identifier: origin.identifier }),
          ownerAgentId: null,
          updatedAt: new Date(),
          visibility,
        })
        .where(where)
        .returning(skillColumns);
      await tx
        .insert(agentSkillBindings)
        .values(buildWorkspacePayload(this.ctx(), { agentId, skillId }))
        .onConflictDoNothing();
      // A library skill is off until an agent turns it on.
      await this.rewritePlugins(tx, agentId, (plugins) => {
        const entry = plugins.find((item) => isEntryOf(item, owned.identifier));
        return [
          ...plugins.filter(
            (item) => !isEntryOf(item, owned.identifier) && !isEntryOf(item, row.identifier),
          ),
          {
            identifier: row.identifier,
            mode: entry ? parsePluginEntry(entry).mode : ('pinned' as const),
          },
        ];
      });
      await this.renameSharedSkill(tx, agentId, owned.identifier, row.identifier);
      return row;
    });

  /**
   * Moves a library skill into one agent, the reverse of
   * {@link promoteToLibrary}: the row changes hands, so its package, files and
   * version history stay as they are. The agent needs no binding or opt-in for
   * its own skill, so both go, and what its share says about the skill follows
   * the new identifier.
   *
   * Returns the blocker instead when the move would take the skill from another
   * agent, clash with one the agent owns, or make it unreadable; nothing is
   * written then. Undefined when the library has no such skill for the caller.
   */
  moveToAgent = async (
    params: MoveToAgentParams,
  ): Promise<{ blocker: SkillMoveBlocker } | { skill: RegistrySkill } | undefined> =>
    this.db.transaction(async (tx) => {
      const { agentId, skillId, visibility } = params;
      const where = and(
        eq(agentSkills.id, skillId),
        isNull(agentSkills.ownerAgentId),
        this.skillScope(),
      );
      const [current] = await tx
        .select({
          forkedFrom: agentSkills.forkedFrom,
          identifier: agentSkills.identifier,
          name: agentSkills.name,
          userId: agentSkills.userId,
        })
        .from(agentSkills)
        .where(where)
        .for('update');
      if (!current) return undefined;

      const blocker = await this.findMoveBlocker(tx, agentId, current, visibility);
      if (blocker) return { blocker };

      const forkedFrom: SkillForkSource = {
        identifier: current.identifier,
        kind: 'library',
        ...(current.forkedFrom && { previous: current.forkedFrom }),
      };
      const [skill] = await tx
        .update(agentSkills)
        .set({
          forkedFrom,
          identifier: params.identifier(current.name),
          ownerAgentId: agentId,
          updatedAt: new Date(),
          visibility,
        })
        .where(where)
        .returning(skillColumns);
      await tx
        .delete(agentSkillBindings)
        .where(
          and(eq(agentSkillBindings.agentId, agentId), eq(agentSkillBindings.skillId, skillId)),
        );
      await this.rewritePlugins(tx, agentId, (plugins) =>
        plugins.filter((item) => !isEntryOf(item, current.identifier)),
      );
      await this.renameSharedSkill(tx, agentId, current.identifier, skill.identifier);
      return { skill };
    });

  /** What stands in the way of {@link moveToAgent}; undefined when nothing does. */
  checkMoveToAgent = async (
    agentId: string,
    skill: MovableSkill,
    visibility: SkillVisibility,
  ): Promise<SkillMoveBlocker | undefined> =>
    this.findMoveBlocker(this.db, agentId, skill, visibility);

  private findMoveBlocker = async (
    db: LobeChatDatabase | Transaction,
    agentId: string,
    skill: MovableSkill,
    visibility: SkillVisibility,
  ): Promise<SkillMoveBlocker | undefined> => {
    if (this.workspaceId && visibility === 'private' && skill.userId !== this.userId)
      return { kind: 'other-member' };

    const [sameName] = await db
      .select({ id: agentSkills.id })
      .from(agentSkills)
      .where(
        and(
          eq(agentSkills.ownerAgentId, agentId),
          sql`lower(${agentSkills.name}) = ${skill.name.toLowerCase()}`,
        ),
      )
      .limit(1);
    if (sameName) return { kind: 'name-taken' };

    // `plugins` is what runs read; a binding left behind by a skill that was
    // switched off is not a use. A live share that grants the skill is one, even
    // with no entry: switching a skill off leaves the grant, and visitor runs
    // take it as the opt-in. Every agent of the library counts, also the private
    // ones of other members. External runtimes load no library skill, and an
    // agent's own skill of the same name is what it runs instead.
    const ownSkills = alias(agentSkills, 'own_skills');
    const carriers = await db
      .select({
        avatar: agents.avatar,
        backgroundColor: agents.backgroundColor,
        id: agents.id,
        name: agents.name,
        plugins: agents.plugins,
        shareConfig: agentShares.shareConfig,
        shareVisibility: agentShares.visibility,
        title: agents.title,
        userId: agents.userId,
        visibility: agents.visibility,
      })
      .from(agents)
      .leftJoin(agentShares, eq(agentShares.agentId, agents.id))
      .where(
        and(
          this.ownershipScope(agents),
          notTrashed(agents.isDeleted),
          ne(agents.id, agentId),
          or(
            carriesPlugin(skill.identifier),
            sql`${agentShares.shareConfig}->'skillGrants' @> ${JSON.stringify([skill.identifier])}::jsonb`,
          ),
          notExists(
            db
              .select({ id: ownSkills.id })
              .from(ownSkills)
              .where(
                and(
                  eq(ownSkills.ownerAgentId, agents.id),
                  notTrashed(ownSkills.isDeleted),
                  sql`lower(${ownSkills.name}) = ${skill.name.toLowerCase()}`,
                ),
              ),
          ),
          sql`COALESCE(jsonb_typeof(${agents.agencyConfig}->'heterogeneousProvider'), '') <> 'object'`,
        ),
      )
      .orderBy(asc(agents.id));
    const users = carriers.flatMap((agent) => {
      const plugins = agent.plugins ?? undefined;
      if (getLibrarySkillMode(plugins, skill.identifier) !== 'disabled')
        return [{ ...agent, visitorsOnly: false }];
      // An explicit off closes the skill to visitors as well.
      const openToVisitors =
        isLiveAgentShareVisibility(agent.shareVisibility) &&
        !!agent.shareConfig?.skillGrants?.includes(skill.identifier) &&
        !getDisabledPluginIds(plugins).includes(skill.identifier);
      return openToVisitors ? [{ ...agent, visitorsOnly: true }] : [];
    });
    if (users.length === 0) return undefined;

    const visible = users.filter(
      (agent) =>
        !this.workspaceId || agent.visibility !== 'private' || agent.userId === this.userId,
    );
    return {
      agents: visible.map(({ avatar, backgroundColor, id, name, title, visitorsOnly }) => ({
        avatar,
        backgroundColor,
        id,
        name: agentDisplayName({ name, title }, ''),
        visitorsOnly,
      })),
      hidden: users.length - visible.length,
      kind: 'in-use',
    };
  };

  /** Rewrites an agent's `plugins` under a row lock, so a concurrent switch is not lost. */
  private rewritePlugins = async (
    tx: Transaction,
    agentId: string,
    rewrite: (plugins: AgentPluginEntry[]) => AgentPluginEntry[],
  ) => {
    const where = and(eq(agents.id, agentId), this.ownershipScope(agents));
    const [agent] = await tx
      .select({ plugins: agents.plugins })
      .from(agents)
      .where(where)
      .for('update');
    if (!agent) return;
    const plugins = Array.isArray(agent.plugins) ? agent.plugins : [];
    await tx
      .update(agents)
      .set({ plugins: rewrite(plugins) })
      .where(where);
  };

  /**
   * An agent's share names skills by identifier: what it opens to visitors and
   * what its creator kept from them. Both follow a skill that changes its
   * identifier, or visitors would lose the first and gain the second.
   */
  private renameSharedSkill = async (
    tx: Transaction,
    agentId: string,
    from: string,
    to: string,
  ) => {
    if (from === to) return;
    const [share] = await tx
      .select({ id: agentShares.id, shareConfig: agentShares.shareConfig })
      .from(agentShares)
      .where(eq(agentShares.agentId, agentId))
      .for('update');
    const config = share?.shareConfig;
    if (!config) return;

    const rename = (ids: string[]) => [...new Set(ids.map((id) => (id === from ? to : id)))];
    const { declinedGrantIds, skillGrants } = config;
    if (!skillGrants?.includes(from) && !declinedGrantIds?.includes(from)) return;
    await tx
      .update(agentShares)
      .set({
        shareConfig: {
          ...config,
          ...(declinedGrantIds && { declinedGrantIds: rename(declinedGrantIds) }),
          ...(skillGrants && { skillGrants: rename(skillGrants) }),
        },
      })
      .where(eq(agentShares.id, share.id));
  };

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
  private ownershipScope = (
    table: typeof agents | typeof agentSkills | typeof agentSkillBindings,
  ) =>
    this.workspaceId
      ? eq(table.workspaceId, this.workspaceId)
      : and(eq(table.userId, this.userId), isNull(table.workspaceId));

  // ========== Versions ==========

  /** Versions a skill in scope still keeps, newest first (optionally capped by `limit`). */
  listVersions = async (
    skillId: string,
    options?: { limit?: number },
  ): Promise<SkillVersionSummary[]> => {
    const query = this.db
      .select({
        createdAt: agentSkillVersions.createdAt,
        id: agentSkillVersions.id,
        note: agentSkillVersions.note,
        origin: agentSkillVersions.origin,
        skillId: agentSkillVersions.skillId,
        summary: sql<string | null>`${agentSkillVersions.origin} ->> 'summary'`,
        version: agentSkillVersions.version,
        zipFileHash: agentSkillVersions.zipFileHash,
      })
      .from(agentSkillVersions)
      .innerJoin(agentSkills, eq(agentSkills.id, agentSkillVersions.skillId))
      .where(and(eq(agentSkillVersions.skillId, skillId), this.skillScope()))
      .orderBy(desc(agentSkillVersions.version));

    return options?.limit ? query.limit(options.limit) : query;
  };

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
