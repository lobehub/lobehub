import type {
  GitHubSkillUpstream,
  SkillBindingVersionPolicy,
  SkillForkSource,
  SkillManifest,
  SkillResourceMeta,
  SkillVersionOrigin,
  SkillVisibility,
} from '@lobechat/types';
import { relations, sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { idGenerator } from '../utils/idGenerator';
import { createdAt, softDeleteColumns, timestamps } from './_helpers';
import { agents } from './agent';
import { documents, globalFiles } from './file';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * The skill registry: one row per skill, whatever its source.
 *
 * Three concerns are kept apart:
 * - **Ownership** is `user_id` + `workspace_id`, as for every content table.
 *   A skill is either a library skill (`owner_agent_id` null), reusable by any
 *   agent that binds it, or owned by one agent (`owner_agent_id` set), which
 *   uses it without a binding and takes it along when copied, moved or
 *   deleted.
 * - **Content** is versioned: every published version is an immutable row in
 *   `agent_skill_versions` (`latest_version` points at the newest). The
 *   editable working copy, when there is one, is a `skills/bundle` document
 *   (`draft_document_id`). `content` / `resources` / `zip_file_hash` here stay
 *   the current-content columns for rows written before versions existed.
 * - **Use** is `agent_skill_bindings`: which agents use a library skill, and
 *   which version.
 */
export const agentSkills = pgTable(
  'agent_skills',
  {
    id: text('id')
      .$defaultFn(() => idGenerator('agentSkills'))
      .primaryKey(),

    // Core identifiers
    name: text('name').notNull(),
    description: text('description').notNull(),
    identifier: text('identifier').notNull(),

    // Source control
    source: text('source', { enum: ['builtin', 'market', 'user'] }).notNull(),

    upstream: jsonb('upstream').$type<GitHubSkillUpstream>(),

    // Manifest (version, author, repository, etc.)
    manifest: jsonb('manifest')
      .$type<SkillManifest>()
      .notNull()
      .default({} as SkillManifest),

    // Content and editor state
    content: text('content'),
    editorData: jsonb('editor_data').$type<Record<string, any>>(),

    // Resource mapping: Record<VirtualPath, SkillResourceMeta>
    resources: jsonb('resources').$type<Record<string, SkillResourceMeta>>().default({}),

    // Raw distribution package (CAS)
    zipFileHash: varchar('zip_file_hash', { length: 64 }).references(() => globalFiles.hashId, {
      onDelete: 'set null',
    }),

    /** Newest published version in `agent_skill_versions`; null until the first one. */
    latestVersion: integer('latest_version'),
    /** Editable working copy: a `skills/bundle` document holding `SKILL.md` and its files. */
    draftDocumentId: varchar('draft_document_id', { length: 255 }).references(() => documents.id, {
      onDelete: 'set null',
    }),
    /** The upstream version this skill was forked from, or the library skill it was moved from. */
    forkedFrom: jsonb('forked_from').$type<SkillForkSource>(),

    // Ownership
    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    /**
     * The agent this skill belongs to; null for a library skill. An agent's own
     * skill is listed only on that agent, needs no binding, and goes with the
     * agent when it is deleted.
     */
    ownerAgentId: text('owner_agent_id').references(() => agents.id, { onDelete: 'cascade' }),

    /**
     * Visibility within the owning workspace, as on `agents` / `documents`:
     * `public` (default, every member) or `private` (the creator). Ignored in
     * personal mode. An agent's own skill mirrors its agent's visibility.
     */
    visibility: text('visibility').$type<SkillVisibility>().default('public').notNull(),

    /** Recycle bin — see `schemas/trash.ts`. */
    ...softDeleteColumns(),
    ...timestamps,
  },
  (t) => [
    // Names are unique per scope: a library skill within its owner (personal)
    // or workspace, an agent's own skill within its agent. The two never
    // collide at runtime — their identifiers carry different prefixes.
    // Built CONCURRENTLY ahead of the deploy under new names; the migration
    // then drops the old `agent_skills_user_name_idx` /
    // `agent_skills_name_workspace_id_unique` (see 0239's header).
    uniqueIndex('agent_skills_user_id_name_unique')
      .on(t.userId, t.name)
      .where(sql`${t.workspaceId} IS NULL AND ${t.ownerAgentId} IS NULL`),
    index('agent_skills_identifier_idx').on(t.identifier),
    index('agent_skills_user_id_idx').on(t.userId),
    index('agent_skills_source_idx').on(t.source),
    index('agent_skills_zip_hash_idx').on(t.zipFileHash),
    index('agent_skills_workspace_id_idx').on(t.workspaceId),
    uniqueIndex('agent_skills_workspace_id_name_unique')
      .on(t.workspaceId, t.name)
      .where(sql`${t.workspaceId} IS NOT NULL AND ${t.ownerAgentId} IS NULL`),
    uniqueIndex('agent_skills_owner_agent_id_name_unique')
      .on(t.ownerAgentId, t.name)
      .where(sql`${t.ownerAgentId} IS NOT NULL`),
    index('agent_skills_draft_document_id_idx').on(t.draftDocumentId),
  ],
);

export const agentSkillsRelations = relations(agentSkills, ({ many, one }) => ({
  bindings: many(agentSkillBindings),
  ownerAgent: one(agents, {
    fields: [agentSkills.ownerAgentId],
    references: [agents.id],
  }),
  user: one(users, {
    fields: [agentSkills.userId],
    references: [users.id],
  }),
  versions: many(agentSkillVersions),
  zipFile: one(globalFiles, {
    fields: [agentSkills.zipFileHash],
    references: [globalFiles.hashId],
  }),
}));

export type NewAgentSkill = typeof agentSkills.$inferInsert;

/**
 * Published versions of a skill. A version never changes once written: a
 * rollback republishes an older version's content as a new one, and a fork
 * keeps the upstream version it copied as the base of later merges.
 * Only the newest versions are kept, plus any a binding pins (see
 * `utils/skillVersionRetention.ts`).
 *
 * `content` / `manifest` / `resources` are the snapshot a run injects without
 * unpacking anything; `zip_file_hash` is the whole package a sandbox or device
 * unpacks to run the skill's scripts.
 */
export const agentSkillVersions = pgTable(
  'agent_skill_versions',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    skillId: text('skill_id')
      .references(() => agentSkills.id, { onDelete: 'cascade' })
      .notNull(),

    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    version: integer('version').notNull(),
    /** `SKILL.md` body at this version. */
    content: text('content').notNull(),
    /** Frontmatter at this version (name, description, license, …). */
    manifest: jsonb('manifest')
      .$type<SkillManifest>()
      .notNull()
      .default({} as SkillManifest),
    /** Files beside `SKILL.md` at this version: Record<VirtualPath, SkillResourceMeta>. */
    resources: jsonb('resources').$type<Record<string, SkillResourceMeta>>().default({}),
    /** The packaged version (CAS). */
    zipFileHash: varchar('zip_file_hash', { length: 64 }).references(() => globalFiles.hashId, {
      onDelete: 'set null',
    }),
    /**
     * What changed for the user, in plain words: the line the version history
     * shows, e.g. "Closes an issue by itself once its fix is released". Null on
     * versions written without one; the history then shows `note`.
     */
    summary: text('summary'),
    /** Why the version exists, for whoever changes the skill next: technical, may name files. */
    note: text('note'),
    origin: jsonb('origin').$type<SkillVersionOrigin>(),

    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('agent_skill_versions_skill_id_version_unique').on(t.skillId, t.version),
    index('agent_skill_versions_user_id_idx').on(t.userId),
    index('agent_skill_versions_workspace_id_idx').on(t.workspaceId),
    index('agent_skill_versions_zip_hash_idx').on(t.zipFileHash),
  ],
);

export const agentSkillVersionsRelations = relations(agentSkillVersions, ({ one }) => ({
  skill: one(agentSkills, {
    fields: [agentSkillVersions.skillId],
    references: [agentSkills.id],
  }),
}));

export type NewAgentSkillVersion = typeof agentSkillVersions.$inferInsert;
export type AgentSkillVersionItem = typeof agentSkillVersions.$inferSelect;

/**
 * Which agents use which library skills, and at which version. An agent's own
 * skills (`agent_skills.owner_agent_id`) need no row here: they always run at
 * their latest version on their own agent.
 */
export const agentSkillBindings = pgTable(
  'agent_skill_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    agentId: text('agent_id')
      .references(() => agents.id, { onDelete: 'cascade' })
      .notNull(),
    skillId: text('skill_id')
      .references(() => agentSkills.id, { onDelete: 'cascade' })
      .notNull(),

    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    versionPolicy: text('version_policy')
      .$type<SkillBindingVersionPolicy>()
      .default('latest')
      .notNull(),
    /** The version a `pinned` binding runs; null for `latest`. */
    pinnedVersion: integer('pinned_version'),

    ...timestamps,
  },
  (t) => [
    uniqueIndex('agent_skill_bindings_agent_id_skill_id_unique').on(t.agentId, t.skillId),
    index('agent_skill_bindings_skill_id_idx').on(t.skillId),
    index('agent_skill_bindings_user_id_idx').on(t.userId),
    index('agent_skill_bindings_workspace_id_idx').on(t.workspaceId),
  ],
);

export const agentSkillBindingsRelations = relations(agentSkillBindings, ({ one }) => ({
  agent: one(agents, {
    fields: [agentSkillBindings.agentId],
    references: [agents.id],
  }),
  skill: one(agentSkills, {
    fields: [agentSkillBindings.skillId],
    references: [agentSkills.id],
  }),
}));

export type NewAgentSkillBinding = typeof agentSkillBindings.$inferInsert;
export type AgentSkillBindingItem = typeof agentSkillBindings.$inferSelect;
