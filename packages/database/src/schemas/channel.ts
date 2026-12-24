import type {
  ChannelAgentGrantMetadata,
  ChannelAgentGrantRevokeReason,
  ChannelAgentGrantStatus,
  ChannelAskInput,
  ChannelAuditDetails,
  ChannelConfig,
  ChannelCredentialGrantRevokeReason,
  ChannelCredentialGrantScope,
  ChannelExecutionConfig,
  ChannelInputManifest,
  ChannelJobBlockCode,
  ChannelJobStatus,
  ChannelJobWake,
  ChannelMemberActorType,
  ChannelMemberConfig,
  ChannelMemberGrantMetadata,
  ChannelMemberGrantRevokeReason,
  ChannelMemberGrantStatus,
  ChannelMemberMetadata,
  ChannelMemberRole,
  ChannelMemberStatus,
  ChannelMessageFavoriteSnapshot,
  ChannelMessageKind,
  ChannelMessageMetadata,
  ChannelMessageRoutingSource,
  ChannelMessageRoutingStatus,
  ChannelMetadata,
  ChannelStatus,
  ChannelThreadMetadata,
  ChannelThreadStatus,
  ChannelVisibility,
} from '@lobechat/types';
import { isNotNull, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgTableExtraConfigValue } from 'drizzle-orm/pg-core';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { idGenerator } from '../utils/idGenerator';
import { createdAt, softDeleteColumns, timestamptz, updatedAt } from './_helpers';
import { agents } from './agent';
import { agentOperations } from './agentOperations';
import { files } from './file';
import { projects } from './project';
import { topics } from './topic';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * Channel: people and Agents in one shared conversation.
 *
 * Access is by membership, not by creator: a user reaches a channel only through an active
 * `channel_members` row. Every write first locks the `channels` row, then touches child rows,
 * so writers always take locks in the same order.
 *
 * Child tables expose `unique (channel_id, id)` so composite foreign keys keep every
 * reference inside its own channel.
 */
export const channels = pgTable(
  'channels',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => idGenerator('channels'))
      .notNull(),
    /**
     * Creator and personal-channel device/cleanup boundary; the human participant of a direct
     * conversation. Channel access and role
     * permissions are checked through membership.
     * NULL once that account is deleted: a workspace channel outlives its creator, while
     * personal channels are deleted explicitly with the account (`UserModel.deleteUser`).
     */
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** NULL for a personal channel. */
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Optional project association; deleting the project preserves the channel. */
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),

    /** Bound Agent for a direct conversation; NULL for a group. Deleted with the Agent. */
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
    /**
     * The other person of a personal conversation between two contacts; `userId` is the one who
     * opened it. Both are owner members. Deleted with either account. One conversation per pair
     * is kept by the application, which serializes opening it.
     */
    peerUserId: text('peer_user_id').references(() => users.id, { onDelete: 'cascade' }),
    /**
     * The two Agents of a conversation between Agents (`agentA:agentB`, sorted), opened when one
     * of `userId`'s Agents asks another. `userId` is its owner member and the execution identity
     * of both Agents; it watches the exchange without being part of it.
     */
    agentPairKey: text('agent_pair_key'),
    /**
     * The group Channel a conversation between Agents was asked from, which is part of its
     * `agentPairKey`: each group gets its own, and that group's active members read it without
     * joining. NULL for one asked from a person's own conversation, which only its owner reads.
     */
    agentPairOriginId: text('agent_pair_origin_id').references((): AnyPgColumn => channels.id, {
      onDelete: 'set null',
    }),

    title: text('title').notNull(),
    /**
     * A custom picture a channel admin sets: an emoji or an image URL. Wins over every derived
     * avatar (project logo, member avatars, "#"); NULL keeps the derived one.
     */
    avatar: text('avatar'),
    /** Last allocated message sequence; incremented under the row lock when a message lands. */
    sequence: integer('sequence').notNull().default(0),
    /**
     * Sync cursor: incremented under the row lock on every change a member's view can see (a
     * message sent, edited, deleted or reacted to; a Thread, member or job changing). The changed
     * row takes the new value as its own `version`, so a client that holds version N reads the
     * rows above N instead of the whole view. Unlike `sequence`, it orders changes, not messages.
     */
    version: bigint('version', { mode: 'number' }).notNull().default(0),
    /** Lifecycle (`ChannelStatus`); trashing is the separate `is_deleted` below. */
    status: text('status').$type<ChannelStatus>().notNull().default('active'),

    /**
     * `public`: any workspace member can find and join. `private`: members only.
     * Ignored for personal channels.
     */
    visibility: text('visibility').$type<ChannelVisibility>().notNull().default('private'),
    /** Validated channel settings; NULL uses the defaults. */
    config: jsonb('config').$type<ChannelConfig>(),
    metadata: jsonb('metadata').$type<ChannelMetadata>().default({}),
    /** Recycle bin — see `schemas/trash.ts`. */
    ...softDeleteColumns(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('channels_user_id_idx').on(t.userId),
    // One direct conversation per person, Agent and scope. The scope is part of the key because
    // an Agent can be transferred to another workspace; leading `agent_id` serves the cascade.
    uniqueIndex('channels_direct_unique')
      .on(t.agentId, t.userId, sql`coalesce(${t.workspaceId}, '')`)
      .where(sql`${t.agentId} IS NOT NULL`),
    // One conversation per Agent pair, person and scope, like the direct conversation.
    uniqueIndex('channels_agent_pair_unique')
      .on(t.agentPairKey, t.userId, sql`coalesce(${t.workspaceId}, '')`)
      .where(sql`${t.agentPairKey} IS NOT NULL`),
    check(
      'channels_direct_visibility_check',
      sql`${t.agentId} IS NULL OR ${t.visibility} = 'private'`,
    ),
    index('channels_project_id_idx')
      .on(t.projectId)
      .where(sql`${t.projectId} IS NOT NULL`),
    index('channels_workspace_visibility_idx').on(t.workspaceId, t.visibility),
  ],
);

/**
 * A person's own sidebar section for organizing channels (Slack-style). Sections belong to one
 * person in one scope: channels are shared, so how each member files them is not a channel
 * property. Built-in sections (pinned, channels, direct messages) are derived, not stored.
 */
export const channelSections = pgTable(
  'channel_sections',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    /** NULL for the personal scope. */
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),
    sort: integer('sort'),
    collapsed: boolean('collapsed').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('channel_sections_user_id_workspace_id_idx').on(t.userId, t.workspaceId)],
);

/**
 * People and Agents in a channel. Mentions, job participants, Thread followers and read
 * positions all reference this one member identity.
 */
export const channelMembers = pgTable(
  'channel_members',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    actorType: text('actor_type').$type<ChannelMemberActorType>().notNull(),

    // Human members
    /**
     * NULL once the account is deleted: retain the member for job and Thread references.
     */
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    role: text('role').$type<ChannelMemberRole>(),
    /** Highest sequence this person has read in the main channel. */
    lastReadSequence: integer('last_read_sequence'),
    /** This person's sidebar section; NULL falls back to the built-in section. */
    sectionId: uuid('section_id').references(() => channelSections.id, { onDelete: 'set null' }),
    /**
     * This person's own order of the conversation inside its section, ascending; NULL until they
     * drag it, and cleared when it moves to another section. Unordered rows lead the section by
     * latest activity.
     */
    sectionSort: integer('section_sort'),
    /**
     * @deprecated Unused duplicate of `pinnedAt`, which carries both the pin and its order. Kept
     * only so dropping it needs no migration; read and write `pinnedAt` instead.
     */
    pinned: boolean('pinned').notNull().default(false),
    /** Hidden from this person's sidebar until new activity reaches them. */
    hidden: boolean('hidden').notNull().default(false),
    /** When this person pinned the conversation atop their own list; NULL when not pinned. */
    pinnedAt: timestamptz('pinned_at'),
    /**
     * This person's private name for the conversation, shown only to them in place of its title;
     * NULL when they set none.
     */
    remark: text('remark'),
    /**
     * What this person goes by in this conversation, shown to everyone in it ahead of their
     * workspace nickname and account name; NULL when they set none.
     */
    nickname: text('nickname'),

    // Agent members
    /** NULL after Agent deletion; keep membership and authored history. */
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    /** Channel routing/execution label; not an Agent configuration copy. */
    name: text('name'),
    description: text('description').notNull().default(''),
    /** Channel-specific device/directory environment only. */
    config: jsonb('config').$type<ChannelMemberConfig>(),
    metadata: jsonb('metadata').$type<ChannelMemberMetadata>().default({}),

    /** Former members keep their row for job and Thread references (`ChannelMemberStatus`). */
    status: text('status').$type<ChannelMemberStatus>().notNull().default('active'),
    /** `channels.version` of the last change to this row; 0 for rows untouched since it was added. */
    version: bigint('version', { mode: 'number' }).notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('channel_members_scope_unique').on(t.channelId, t.id),
    index('channel_members_channel_version_idx').on(t.channelId, t.version),
    uniqueIndex('channel_members_channel_user_unique')
      .on(t.channelId, t.userId)
      .where(sql`${t.userId} IS NOT NULL`),
    index('channel_members_user_id_idx').on(t.userId),
    index('channel_members_section_id_idx')
      .on(t.sectionId)
      .where(sql`${t.sectionId} IS NOT NULL`),
    index('channel_members_agent_id_idx').on(t.agentId),
    // One constraint per rule, so a new actor type adds constraints instead of rewriting these.
    check('channel_members_actor_type_check', sql`${t.actorType} IN ('user', 'agent')`),
    check(
      'channel_members_user_shape_check',
      sql`${t.actorType} <> 'user' OR ${t.role} IS NOT NULL`,
    ),
    check(
      'channel_members_agent_shape_check',
      sql`${t.actorType} <> 'agent' OR (${t.name} IS NOT NULL AND ${t.config} IS NOT NULL)`,
    ),
    // Membership lookups match on `user_id`, so only a person may carry one.
    check(
      'channel_members_user_id_owner_check',
      sql`${t.userId} IS NULL OR ${t.actorType} = 'user'`,
    ),
    check('channel_members_role_owner_check', sql`${t.role} IS NULL OR ${t.actorType} = 'user'`),
    check(
      'channel_members_agent_id_owner_check',
      sql`${t.agentId} IS NULL OR ${t.actorType} = 'agent'`,
    ),
    // Sidebar placement is a person's view; Agent members have no sidebar.
    check(
      'channel_members_section_id_owner_check',
      sql`${t.sectionId} IS NULL OR ${t.actorType} = 'user'`,
    ),
    check(
      'channel_members_config_owner_check',
      sql`${t.config} IS NULL OR ${t.actorType} <> 'user'`,
    ),
  ],
);

/**
 * Approval to run an Agent member on someone's personal device (or a private shared one).
 * Binds to one (member, device, directory, environment revision); a switch needs a new grant.
 * An approved grant covers every current and future person in the channel.
 */
export const channelMemberGrants = pgTable(
  'channel_member_grants',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    memberId: uuid('member_id').notNull(),
    /** Device owner who approves, rejects or revokes. */
    deviceOwnerId: text('device_owner_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    deviceId: varchar('device_id', { length: 64 }).notNull(),
    /** Canonical path, so `/repo` and `/repo/` bind to the same grant. */
    workingDirectory: text('working_directory').notNull(),
    /** Person who pulled the member in or switched its environment. */
    requestedByMemberId: uuid('requested_by_member_id').notNull(),

    status: text('status').$type<ChannelMemberGrantStatus>().notNull().default('pending'),
    decidedAt: timestamptz('decided_at'),
    revokedAt: timestamptz('revoked_at'),
    revokeReason: text('revoke_reason').$type<ChannelMemberGrantRevokeReason>(),
    metadata: jsonb('metadata').$type<ChannelMemberGrantMetadata>().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('channel_member_grants_member_unique').on(t.memberId),
    index('channel_member_grants_owner_status_idx').on(t.deviceOwnerId, t.status),
    foreignKey({
      columns: [t.channelId, t.memberId],
      foreignColumns: [channelMembers.channelId, channelMembers.id],
      name: 'channel_member_grants_member_fk',
    }),
    foreignKey({
      columns: [t.channelId, t.requestedByMemberId],
      foreignColumns: [channelMembers.channelId, channelMembers.id],
      name: 'channel_member_grants_requester_fk',
    }),
  ],
);

/**
 * An Agent owner's consent for others in the Channel to run their Agent member as the owner, at
 * the owner's cost. `granteeMemberId` and `threadId` narrow the scope; leaving both empty covers
 * the whole Channel, and a reply runs when any live grant matches its requester and Thread.
 * A changed scope is a new row, so a decision never carries over to a scope the owner did not see.
 */
export const channelAgentGrants = pgTable(
  'channel_agent_grants',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    /** The Agent member the grant lets others run. */
    memberId: uuid('member_id').notNull(),
    /** Agent owner who approves, rejects or revokes, and who pays for the runs. */
    ownerId: text('owner_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    /** Person the grant covers; empty covers everyone in the Channel. */
    granteeMemberId: uuid('grantee_member_id'),
    /** Thread the grant covers; empty covers the main timeline and every Thread. */
    threadId: text('thread_id'),
    /** Person who asked for it; empty when the owner granted it themselves. */
    requestedByMemberId: uuid('requested_by_member_id'),

    status: text('status').$type<ChannelAgentGrantStatus>().notNull().default('pending'),
    decidedAt: timestamptz('decided_at'),
    revokedAt: timestamptz('revoked_at'),
    revokeReason: text('revoke_reason').$type<ChannelAgentGrantRevokeReason>(),
    metadata: jsonb('metadata').$type<ChannelAgentGrantMetadata>().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // One live grant per scope; decided-against and revoked rows stay as history.
    uniqueIndex('channel_agent_grants_live_scope_unique')
      .on(
        t.memberId,
        sql`coalesce(${t.granteeMemberId}::text, '')`,
        sql`coalesce(${t.threadId}, '')`,
      )
      .where(sql`${t.status} IN ('pending', 'approved')`),
    index('channel_agent_grants_owner_status_idx').on(t.ownerId, t.status),
    index('channel_agent_grants_grantee_idx').on(t.granteeMemberId),
    foreignKey({
      columns: [t.channelId, t.memberId],
      foreignColumns: [channelMembers.channelId, channelMembers.id],
      name: 'channel_agent_grants_member_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.channelId, t.granteeMemberId],
      foreignColumns: [channelMembers.channelId, channelMembers.id],
      name: 'channel_agent_grants_grantee_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.channelId, t.requestedByMemberId],
      foreignColumns: [channelMembers.channelId, channelMembers.id],
      name: 'channel_agent_grants_requester_fk',
    }),
    foreignKey({
      columns: [t.channelId, t.threadId],
      foreignColumns: [channelThreads.channelId, channelThreads.id],
      name: 'channel_agent_grants_thread_fk',
    }).onDelete('cascade'),
  ],
);

/**
 * A Channel member authorizing an Agent's credential request with a private key from their own
 * vault. The value never leaves the grantor's vault: runs resolve it at run time with the grantor
 * as vault owner. One row per key. `scope` picks the reach (`ChannelCredentialGrantScope`):
 * `once` covers only the runs answering the card's continue message, `thread` / `channel` cover
 * this Agent there for any member, `agent` covers this Agent in any Channel the grantor is in.
 * Revoked rows stay as history; deleting or rotating the credential revokes its grants.
 */
export const channelCredentialGrants = pgTable(
  'channel_credential_grants',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    /** Member whose private vault holds the key, and who can revoke. */
    grantorId: text('grantor_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    agentId: text('agent_id')
      .references(() => agents.id, { onDelete: 'cascade' })
      .notNull(),
    /** Credential key the Agent asked for. */
    key: text('key').notNull(),
    /** Market credential id granted; a different id at run time means it was replaced. */
    credentialId: integer('credential_id').notNull(),
    scope: text('scope').$type<ChannelCredentialGrantScope>().notNull(),
    /** Empty only for `agent` scope. */
    channelId: text('channel_id').references(() => channels.id, { onDelete: 'cascade' }),
    /** Set for `thread` scope (and for a `once` grant asked from a Thread). */
    threadId: text('thread_id'),
    /** The credential request card the grant answered. */
    sourceMessageId: uuid('source_message_id'),
    /** Person whose run asked for the key. */
    requesterId: text('requester_id').references(() => users.id, { onDelete: 'set null' }),
    /** Continue message posted for the requester after granting; a `once` grant covers its runs. */
    continueMessageId: uuid('continue_message_id'),

    expiresAt: timestamptz('expires_at'),
    revokedAt: timestamptz('revoked_at'),
    revokeReason: text('revoke_reason').$type<ChannelCredentialGrantRevokeReason>(),
    lastUsedAt: timestamptz('last_used_at'),
    /** Requester of the run that last used the grant. */
    lastUsedBy: text('last_used_by').references(() => users.id, { onDelete: 'set null' }),
    lastOperationId: text('last_operation_id'),
    useCount: integer('use_count').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // One live grant per scope; granting the same scope again replaces or extends it. The
    // grantor's own allow is apart from what they grant others, and names the credential of one
    // workspace, so each workspace holds its own. Keyed on whether the grant is their own, not on
    // the requester, so a requester deleted (set null) never makes two live grants clash.
    uniqueIndex('channel_credential_grants_live_scope_unique')
      .on(
        t.grantorId,
        sql`coalesce(${t.requesterId} = ${t.grantorId}, false)`,
        sql`coalesce(${t.workspaceId}, '')`,
        t.agentId,
        t.key,
        t.scope,
        sql`coalesce(${t.channelId}, '')`,
        sql`coalesce(${t.threadId}, '')`,
      )
      .where(sql`${t.revokedAt} IS NULL AND ${t.scope} <> 'once'`),
    index('channel_credential_grants_grantor_created_idx').on(t.grantorId, t.createdAt),
    index('channel_credential_grants_grantor_credential_idx').on(t.grantorId, t.credentialId),
    index('channel_credential_grants_agent_key_idx').on(t.agentId, t.key),
    index('channel_credential_grants_channel_thread_idx').on(t.channelId, t.threadId),
    index('channel_credential_grants_source_message_idx').on(t.sourceMessageId),
    check(
      'channel_credential_grants_agent_scope_check',
      sql`${t.scope} <> 'agent' OR (${t.channelId} IS NULL AND ${t.threadId} IS NULL)`,
    ),
    check(
      'channel_credential_grants_channel_scope_check',
      sql`${t.scope} NOT IN ('channel', 'thread') OR ${t.channelId} IS NOT NULL`,
    ),
    check(
      'channel_credential_grants_thread_scope_check',
      sql`${t.scope} <> 'thread' OR ${t.threadId} IS NOT NULL`,
    ),
    check(
      'channel_credential_grants_once_expiry_check',
      sql`${t.scope} <> 'once' OR ${t.expiresAt} IS NULL`,
    ),
    foreignKey({
      columns: [t.channelId, t.threadId],
      foreignColumns: [channelThreads.channelId, channelThreads.id],
      name: 'channel_credential_grants_thread_fk',
    }).onDelete('cascade'),
  ],
);

export const channelAudit = pgTable(
  'channel_audit',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    /** e.g. `routing_decided`, `run_claimed`, `writer_isolated`. */
    event: text('event').notNull(),
    targetId: text('target_id').notNull(),
    details: jsonb('details').$type<ChannelAuditDetails>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index('channel_audit_channel_event_idx').on(t.channelId, t.event, t.createdAt),
    index('channel_audit_target_event_idx').on(t.targetId, t.event, t.createdAt),
  ],
);

export const channelThreads = pgTable(
  'channel_threads',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => idGenerator('channelThreads'))
      .notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    rootMessageId: uuid('root_message_id').notNull(),
    rootSequence: integer('root_sequence').notNull(),
    /**
     * The person who opened the Thread: whoever named it, branched it from a message, or asked
     * the Agent that opened it or moved its reply into it. An external member of the Channel may
     * archive only the Threads they opened. NULL for Threads opened before this was recorded, and
     * once that account is deleted.
     */
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Member ids (people and Agents) following this Thread. */
    followerMemberIds: jsonb('follower_member_ids').$type<string[]>().notNull().default([]),
    /**
     * Lifecycle (`ChannelThreadStatus`). An archived Thread still holds its root, so the
     * uniqueness below excludes only trashed rows.
     */
    status: text('status').$type<ChannelThreadStatus>().notNull().default('active'),
    metadata: jsonb('metadata').$type<ChannelThreadMetadata>().default({}),
    /** `channels.version` of the last change to this row; 0 for rows untouched since it was added. */
    version: bigint('version', { mode: 'number' }).notNull().default(0),
    /** Recycle bin — see `schemas/trash.ts`. */
    ...softDeleteColumns(),
    createdAt: createdAt(),
  },
  // Threads and messages reference each other; the annotation breaks the type cycle.
  (t): PgTableExtraConfigValue[] => [
    unique('channel_threads_scope_unique').on(t.channelId, t.id),
    index('channel_threads_channel_version_idx').on(t.channelId, t.version),
    // One live Thread per root message; a trashed Thread keeps its row until restore or purge.
    uniqueIndex('channel_threads_root_unique')
      .on(t.channelId, t.rootMessageId)
      .where(sql`${t.isDeleted} IS NOT TRUE`),
    foreignKey({
      columns: [t.channelId, t.rootMessageId],
      foreignColumns: [channelMessages.channelId, channelMessages.id],
      name: 'channel_threads_root_fk',
    }),
  ],
);

/** Public Channel timeline, independent of Agent conversation messages. */
export const channelMessages = pgTable(
  'channel_messages',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    threadId: text('thread_id'),
    sequence: integer('sequence').notNull(),
    /** What the message is (`ChannelMessageKind`); its payload is `metadata.<kind>`. */
    kind: text('kind').$type<ChannelMessageKind>().notNull().default('text'),
    content: text('content').notNull(),
    /** Actual human sender, not the owner/requester of an Agent reply. */
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    /**
     * Actual Agent sender: of a reply, or of a request one Agent sent another in their
     * conversation. Author deletion retains group history and clears its reference.
     */
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    /** Mentioned member ids. Mentioned Agents run; mentioned people are only notified. */
    mentions: jsonb('mentions').$type<string[]>().notNull().default([]),
    /** Client retry key for a human message; run identity for a published reply. */
    requestKey: text('request_key').notNull(),
    replyToId: uuid('reply_to_id'),

    routingStatus: text('routing_status').$type<ChannelMessageRoutingStatus>().notNull(),
    /** Where the recipients came from. NULL until routing settles, and on replies. */
    routingSource: text('routing_source').$type<ChannelMessageRoutingSource>(),
    /** Human-readable explanation of why these recipients (or none) were chosen. */
    routingReason: text('routing_reason'),
    /**
     * Incremented each time routing starts. A `decide()` result is written back only when its
     * attempt still matches, so a late answer cannot overwrite a retry.
     */
    routingAttempt: integer('routing_attempt').notNull().default(0),
    /** Agent member ids that actually received a job for this message. */
    recipientMemberIds: jsonb('recipient_member_ids').$type<string[]>().notNull().default([]),
    metadata: jsonb('metadata').$type<ChannelMessageMetadata>().default({}),
    /**
     * `channels.version` of the last change to this message, its reactions or its attachments;
     * 0 for messages untouched since it was added.
     */
    version: bigint('version', { mode: 'number' }).notNull().default(0),

    createdAt: createdAt(),
  },
  // Threads and messages reference each other; the annotation breaks the type cycle.
  (t): PgTableExtraConfigValue[] => [
    unique('channel_messages_scope_unique').on(t.channelId, t.id),
    index('channel_messages_channel_version_idx').on(t.channelId, t.version),
    uniqueIndex('channel_messages_sequence_unique').on(t.channelId, t.sequence),
    uniqueIndex('channel_messages_request_key_unique').on(t.channelId, t.requestKey),
    index('channel_messages_thread_sequence_idx').on(t.channelId, t.threadId, t.sequence),
    // Lookup for the ON DELETE action when an agent is hard-deleted (recycle-bin purge).
    index('channel_messages_agent_id_idx').on(t.agentId).where(isNotNull(t.agentId)),
    /** Latest request per branch, without scanning Agent replies. */
    index('channel_messages_request_sequence_idx')
      .on(t.channelId, t.threadId, t.sequence)
      .where(sql`${t.routingStatus} <> 'reply'`),
    index('channel_messages_routing_pending_idx')
      .on(t.channelId, t.id)
      .where(sql`${t.routingStatus} = 'pending'`),
    foreignKey({
      columns: [t.channelId, t.threadId],
      foreignColumns: [channelThreads.channelId, channelThreads.id],
      name: 'channel_messages_thread_fk',
    }),
    // Both may be NULL after author deletion. Writers require one live sender on creation.
    check('channel_messages_sender_check', sql`${t.userId} IS NULL OR ${t.agentId} IS NULL`),
    check(
      'channel_messages_user_sender_check',
      sql`${t.routingStatus} <> 'reply' OR ${t.userId} IS NULL`,
    ),
  ],
);

/** Public attachment links are independent of internal conversation messages. */
export const channelMessageFiles = pgTable(
  'channel_message_files',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    messageId: uuid('message_id')
      .references(() => channelMessages.id, { onDelete: 'cascade' })
      .notNull(),
    fileId: text('file_id')
      .references(() => files.id, { onDelete: 'cascade' })
      .notNull(),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    unique('channel_message_files_message_file_unique').on(t.messageId, t.fileId),
    index('channel_message_files_file_idx').on(t.fileId),
  ],
);

/**
 * One member's emoji reaction to a message. People and Agents react through their member row,
 * so an Agent can acknowledge with 👀 and finish with ✅ instead of posting a message.
 */
export const channelMessageReactions = pgTable(
  'channel_message_reactions',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    messageId: uuid('message_id').notNull(),
    memberId: uuid('member_id').notNull(),
    /** A Unicode emoji (`👍`) or a custom emoji id (`emj_xxx`). */
    emoji: text('emoji').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('channel_message_reactions_message_member_emoji_unique').on(
      t.messageId,
      t.memberId,
      t.emoji,
    ),
    index('channel_message_reactions_channel_member_idx').on(t.channelId, t.memberId),
    foreignKey({
      columns: [t.channelId, t.messageId],
      foreignColumns: [channelMessages.channelId, channelMessages.id],
      name: 'channel_message_reactions_message_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.channelId, t.memberId],
      foreignColumns: [channelMembers.channelId, channelMembers.id],
      name: 'channel_message_reactions_member_fk',
    }).onDelete('cascade'),
  ],
);

/**
 * Messages pinned to a Channel's main timeline (capped at 5 per Channel by the application).
 * People and Agents pin through their member row; deleting the message cascades the pin away.
 */
export const channelMessagePins = pgTable(
  'channel_message_pins',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    messageId: uuid('message_id').notNull(),
    /** Member (person or Agent) who pinned the message; NULL if that member row is purged. */
    pinnedByMemberId: uuid('pinned_by_member_id').references(() => channelMembers.id, {
      onDelete: 'set null',
    }),
    pinnedAt: timestamptz('pinned_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('channel_message_pins_channel_message_unique').on(t.channelId, t.messageId),
    index('channel_message_pins_channel_id_idx').on(t.channelId),
    foreignKey({
      columns: [t.channelId, t.messageId],
      foreignColumns: [channelMessages.channelId, channelMessages.id],
      name: 'channel_message_pins_message_fk',
    }).onDelete('cascade'),
  ],
);

/**
 * A message one person saved to their own favorites. The snapshot is taken when they save it, so
 * the favorite stays readable after they leave the Channel or the message or Channel is deleted
 * (the references then turn NULL). Opening the original goes through the normal access checks.
 */
export const channelMessageFavorites = pgTable(
  'channel_message_favorites',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    messageId: uuid('message_id').references(() => channelMessages.id, { onDelete: 'set null' }),
    channelId: text('channel_id').references(() => channels.id, { onDelete: 'set null' }),
    /** What the message looked like when it was saved; see `ChannelMessageFavoriteSnapshot`. */
    snapshot: jsonb('snapshot').$type<ChannelMessageFavoriteSnapshot>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('channel_message_favorites_user_message_unique')
      .on(t.userId, t.messageId)
      .where(sql`${t.messageId} IS NOT NULL`),
    index('channel_message_favorites_user_created_idx').on(t.userId, t.createdAt.desc()),
    // Lookups for the ON DELETE actions when a message or a Channel is purged.
    index('channel_message_favorites_message_id_idx')
      .on(t.messageId)
      .where(sql`${t.messageId} IS NOT NULL`),
    index('channel_message_favorites_channel_id_idx')
      .on(t.channelId)
      .where(sql`${t.channelId} IS NOT NULL`),
  ],
);

/**
 * One delivery of one message to one Agent member; each member drains its jobs FIFO.
 *
 * Claiming a job reserves one canonical `agent_operations` row in a normal Agent
 * topic (continued when safe); execution status, errors, usage and traces live on the
 * operation. The job keeps only what the operation cannot: the frozen input, the execution
 * lease, the writer lock and publication of the final reply.
 *
 * The retired delivery_key column is intentionally absent from the ORM schema. Migration
 * 0197 retains it physically for older binaries; a later custom migration can remove it.
 */
export const channelJobs = pgTable(
  'channel_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    channelId: text('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    memberId: uuid('member_id').notNull(),
    messageId: uuid('message_id').notNull(),
    threadId: text('thread_id'),
    /** Member who triggered the request; its user is the execution identity. */
    requesterMemberId: uuid('requester_member_id').notNull(),
    /**
     * Channel outcome of this delivery. It may settle while the writer is still held, e.g. a
     * stop cancels the job before the process exits; the locks follow `writerHeld`.
     */
    status: text('status').$type<ChannelJobStatus>().notNull().default('queued'),
    blockedReason: text('blocked_reason'),
    /** Machine-readable cause for `blockedReason`; clients must not parse the text. */
    blockedCode: text('blocked_code').$type<ChannelJobBlockCode>(),
    /**
     * The topic a queued job waits on while another run holds it (`topic_busy`,
     * `topic_awaiting_human`), so its owner can open that run. Kept apart from `topicId`, which
     * only a claim sets: a queued job with a `topicId` is one that resumes its own topic.
     */
    blockedTopicId: text('blocked_topic_id').references(() => topics.id, { onDelete: 'set null' }),

    // Execution, set when the job is claimed
    /** Actual claim time under the Channel lock; delayed routing can invert request order. */
    claimedAt: timestamptz('claimed_at'),
    /** Source-side link to the ordinary Agent conversation. */
    topicId: text('topic_id').references(() => topics.id, { onDelete: 'set null' }),
    /** Canonical execution reserved at claim time; NULL while the job waits. */
    operationId: text('operation_id')
      .unique()
      .references((): AnyPgColumn => agentOperations.id, { onDelete: 'set null' }),
    /** Why the member was woken, frozen at delivery. NULL means an owed answer (`mention`). */
    wake: jsonb('wake').$type<ChannelJobWake>(),
    /** Where the run's input ends, frozen at claim; later messages belong to the next job. */
    manifest: jsonb('manifest').$type<ChannelInputManifest>(),
    /** Effective Agent settings and Channel environment frozen at claim time. */
    executionConfig: jsonb('execution_config').$type<ChannelExecutionConfig>(),
    /** Device of a device-hosted run; with `workingDirectory` it forms the directory lock. */
    deviceId: varchar('device_id', { length: 64 }),
    /** Canonical working directory acknowledged by the device. */
    workingDirectory: text('working_directory'),
    /** When the runtime confirmed it took the input. An unknown delivery never gets one. */
    acceptedAt: timestamptz('accepted_at'),
    /** Process (or queue worker) currently driving the run. */
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamptz('lease_expires_at'),
    /**
     * Set when the job is claimed. Cleared only by physical stop confirmation (process tree
     * ended, or the native operation finished) or a trusted failure before dispatch, when
     * nothing ran. Leases, idleness, interrupts and operation completion do not clear it.
     */
    writerHeld: boolean('writer_held').notNull().default(false),
    /**
     * Set when termination could not be confirmed in time (INC-049). Publication is revoked so
     * the member may run again, though not in the same device directory until the stop is
     * confirmed: isolation frees the member's branch but never `writerHeld`.
     */
    isolatedAt: timestamptz('isolated_at'),
    /** Final answer saved by the run; immutable once set. */
    draft: text('draft'),
    /** Questions the run asked (`lobe-channel.askUser`), posted with its reply as an `ask`. */
    ask: jsonb('ask').$type<ChannelAskInput>(),
    /** A revoked job never publishes. Set by stops, failures and isolation. */
    publicationRevoked: boolean('publication_revoked').notNull().default(false),
    publishedMessageId: uuid('published_message_id'),
    /** `channels.version` of the last change to this row; 0 for rows untouched since it was added. */
    version: bigint('version', { mode: 'number' }).notNull().default(0),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('channel_jobs_scope_unique').on(t.channelId, t.id),
    index('channel_jobs_channel_version_idx').on(t.channelId, t.version),
    uniqueIndex('channel_jobs_delivery_unique').on(t.messageId, t.memberId),
    index('channel_jobs_channel_status_idx').on(t.channelId, t.status),
    index('channel_jobs_continuation_idx').on(
      t.memberId,
      t.requesterMemberId,
      t.threadId,
      t.claimedAt,
    ),
    index('channel_jobs_topic_idx').on(t.topicId, t.publishedMessageId),
    // Deleting a topic looks up the jobs waiting on it (`ON DELETE SET NULL`); few ever are.
    index('channel_jobs_blocked_topic_idx')
      .on(t.blockedTopicId)
      .where(sql`${t.blockedTopicId} IS NOT NULL`),
    index('channel_jobs_member_queue_idx').on(t.memberId, t.status, t.createdAt),
    index('channel_jobs_lease_expires_idx')
      .on(t.leaseExpiresAt)
      .where(sql`${t.writerHeld} AND ${t.isolatedAt} IS NULL`),
    /**
     * Live writers by device directory. The locks themselves are application rules checked in
     * `claimJob` (one writer per member and branch under the channel lock, one per device
     * directory under an advisory lock), not database constraints, so they can change freely.
     */
    index('channel_jobs_active_directory_idx')
      .on(t.deviceId, t.workingDirectory)
      .where(sql`${t.writerHeld}`),
    foreignKey({
      columns: [t.channelId, t.memberId],
      foreignColumns: [channelMembers.channelId, channelMembers.id],
      name: 'channel_jobs_member_fk',
    }),
    foreignKey({
      columns: [t.channelId, t.requesterMemberId],
      foreignColumns: [channelMembers.channelId, channelMembers.id],
      name: 'channel_jobs_requester_fk',
    }),
    foreignKey({
      columns: [t.channelId, t.messageId],
      foreignColumns: [channelMessages.channelId, channelMessages.id],
      name: 'channel_jobs_message_fk',
    }),
    foreignKey({
      columns: [t.channelId, t.threadId],
      foreignColumns: [channelThreads.channelId, channelThreads.id],
      name: 'channel_jobs_thread_fk',
    }),
  ],
);

export type ChannelItem = typeof channels.$inferSelect;
export type NewChannel = typeof channels.$inferInsert;
export type ChannelMemberItem = typeof channelMembers.$inferSelect;
export type ChannelSectionItem = typeof channelSections.$inferSelect;
export type NewChannelMember = typeof channelMembers.$inferInsert;
export type ChannelMemberGrantItem = typeof channelMemberGrants.$inferSelect;
export type ChannelAgentGrantItem = typeof channelAgentGrants.$inferSelect;
export type NewChannelAgentGrant = typeof channelAgentGrants.$inferInsert;
export type ChannelCredentialGrantItem = typeof channelCredentialGrants.$inferSelect;
export type NewChannelCredentialGrant = typeof channelCredentialGrants.$inferInsert;
export type ChannelThreadItem = typeof channelThreads.$inferSelect;
export type ChannelMessageItem = typeof channelMessages.$inferSelect;
export type NewChannelMessage = typeof channelMessages.$inferInsert;
export type ChannelMessagePinItem = typeof channelMessagePins.$inferSelect;
export type ChannelMessageFavoriteItem = typeof channelMessageFavorites.$inferSelect;
export type ChannelJobItem = typeof channelJobs.$inferSelect;
