import type { ChatTopicMetadata, ThreadMetadata, TopicVisibility } from '@lobechat/types';
import { isNotNull, sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createInsertSchema, createUpdateSchema } from 'drizzle-zod';
import { z } from 'zod';

import { generateShareToken, idGenerator } from '../utils/idGenerator';
import { amountNumeric, createdAt, softDeleteColumns, timestamps, timestamptz } from './_helpers';
import { agents } from './agent';
import { chatGroups } from './chatGroup';
import { documents } from './file';
import { projects, projectWorkingDirectories } from './project';
import { sessions } from './session';
import { users } from './user';
import { workspaces } from './workspace';

export const topics = pgTable(
  'topics',
  {
    id: text('id')
      .$defaultFn(() => idGenerator('topics'))
      .primaryKey(),
    title: text('title'),
    favorite: boolean('favorite').default(false),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    content: text('content'),
    editorData: jsonb('editor_data'),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
    groupId: text('group_id').references(() => chatGroups.id, { onDelete: 'cascade' }),
    /** Business project this conversation belongs to, independent of its execution directory. */
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** Optional project directory used as the conversation's execution context. */
    projectWorkingDirectoryId: uuid('project_working_directory_id').references(
      () => projectWorkingDirectories.id,
      { onDelete: 'set null' },
    ),
    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: text('client_id'),
    description: text('description'),
    historySummary: text('history_summary'),
    metadata: jsonb('metadata').$type<ChatTopicMetadata | undefined>(),
    trigger: text('trigger'), // 'cron' | 'chat' | 'api' | 'eval' | 'share' - topic creation trigger source
    mode: text('mode'), // 'temp' | 'test' | 'default' - topic usage scenario
    status: text('status', {
      enum: [
        'active',
        'running',
        'waitingForHuman',
        'scheduled',
        'failed',
        'completed',
        'archived',
        'unread',
      ],
    }),
    completedAt: timestamptz('completed_at'),
    /**
     * Denormalized "latest message activity": the newest `updated_at` among the
     * topic's live messages, bumped forward (never backward) by every message
     * write path. Topic lists sort by `COALESCE(last_message_at, updated_at)`
     * instead of a per-topic correlated subquery over `messages`.
     *
     * NULL means "no message written since the column shipped" — legacy rows
     * not yet backfilled, or topics without messages — and falls back to
     * `updated_at`. Deleting a message does not move it backward.
     *
     * @example 2026-11-27T08:30:12.345Z — the assistant reply's last persisted write
     */
    lastMessageAt: timestamptz('last_message_at'),

    // ---- Usage & cost aggregates (denormalized roll-up of the topic's operations) ----
    // Kept nullable: NULL means "not measured yet" so in-flight / legacy topics
    // don't pollute SUM/AVG aggregates as if they were $0 / 0-token topics.
    totalCost: amountNumeric('total_cost'),
    // bigint: a long-running topic re-sends its context on every call, so the
    // running sum passes the int4 limit (2,147,483,647) after enough replies.
    totalInputTokens: bigint('total_input_tokens', { mode: 'number' }),
    totalOutputTokens: bigint('total_output_tokens', { mode: 'number' }),
    totalTokens: bigint('total_tokens', { mode: 'number' }),
    // Full per-model cost / usage breakdowns for slice-and-dice analytics.
    cost: jsonb('cost').$type<Record<string, unknown>>(),
    usage: jsonb('usage').$type<Record<string, unknown>>(),
    // Primary model / provider snapshot, promoted from metadata so it is indexable for GROUP BY.
    model: text('model'),
    provider: text('provider'),

    /**
     * Visitor identity for agent-share originated topics.
     * Unauthenticated: browser-generated UUID stored in localStorage.
     * After login: overwritten with the user's actual userId by the application layer.
     * NULL for regular (non-share) conversations.
     */
    senderId: text('sender_id'),

    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    /**
     * Workspace view access of this topic. `NULL` is a business value — follow
     * the owning agent / group — so the column deliberately has no default.
     * Ignored outside a workspace. See `TopicVisibility`.
     */
    visibility: text('visibility').$type<TopicVisibility>(),
    /** Recycle bin — see `schemas/trash.ts`. */
    ...softDeleteColumns(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('topics_client_id_user_id_unique').on(t.clientId, t.userId),
    index('topics_created_at_idx').on(t.createdAt),
    index('topics_user_id_idx').on(t.userId),
    index('topics_id_user_id_idx').on(t.id, t.userId),
    index('topics_session_id_idx').on(t.sessionId),
    index('topics_group_id_idx').on(t.groupId),
    index('topics_agent_id_idx').on(t.agentId),
    index('topics_project_id_idx').on(t.projectId).where(isNotNull(t.projectId)),
    index('topics_project_working_directory_id_idx')
      .on(t.projectWorkingDirectoryId)
      .where(isNotNull(t.projectWorkingDirectoryId)),
    index('topics_trigger_idx').on(t.trigger),
    index('topics_status_idx').on(t.status),
    index('topics_model_idx').on(t.model),
    index('topics_provider_idx').on(t.provider),
    index('topics_user_id_completed_at_idx').on(t.userId, t.completedAt),
    index('topics_sender_id_idx').on(t.senderId),
    index('topics_workspace_id_idx').on(t.workspaceId),
    // Topic list (`TopicModel.query` agent branch): equality on scope + agent,
    // then the `favorite DESC, activity DESC` ORDER BY read straight off the
    // index, so a LIMIT stops after one page instead of sorting every topic.
    // Personal and workspace scopes get one partial index each, matching the
    // `buildWorkspaceWhere` predicate shapes.
    index('topics_user_id_agent_id_activity_idx')
      .on(t.userId, t.agentId, t.favorite, sql`COALESCE(${t.lastMessageAt}, ${t.updatedAt})`)
      .where(sql`${t.workspaceId} IS NULL AND ${t.isDeleted} IS NOT TRUE`),
    index('topics_workspace_id_agent_id_activity_idx')
      .on(t.workspaceId, t.agentId, t.favorite, sql`COALESCE(${t.lastMessageAt}, ${t.updatedAt})`)
      .where(sql`${t.workspaceId} IS NOT NULL AND ${t.isDeleted} IS NOT TRUE`),
    index('topics_extract_status_gin_idx').using(
      'gin',
      sql`(metadata->'userMemoryExtractStatus') jsonb_path_ops`,
    ),
  ],
);

export type NewTopic = typeof topics.$inferInsert;
export type TopicItem = typeof topics.$inferSelect;

/** Single source of truth for thread `type` — column def + zod schemas share this. */
export const THREAD_TYPE = ['continuation', 'standalone', 'isolation', 'eval'] as const;

/** Single source of truth for thread `status` — column def + zod schemas share this. */
export const THREAD_STATUS = [
  'active',
  'processing',
  'pending',
  'inReview',
  'todo',
  'cancel',
  'completed',
  'failed',
] as const;

// @ts-ignore
export const threads = pgTable(
  'threads',
  {
    id: text('id')
      .$defaultFn(() => idGenerator('threads', 16))
      .primaryKey(),

    title: text('title'),
    content: text('content'),
    editor_data: jsonb('editor_data'),
    type: text('type', { enum: THREAD_TYPE }).notNull(),
    status: text('status', { enum: THREAD_STATUS }),

    topicId: text('topic_id')
      .references(() => topics.id, { onDelete: 'cascade' })
      .notNull(),
    sourceMessageId: text('source_message_id'),
    // @ts-ignore
    parentThreadId: text('parent_thread_id').references(() => threads.id, { onDelete: 'set null' }),
    clientId: text('client_id'),

    agentId: text('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
    groupId: text('group_id').references(() => chatGroups.id, { onDelete: 'cascade' }),
    metadata: jsonb('metadata').$type<ThreadMetadata | undefined>(),

    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),

    lastActiveAt: timestamptz('last_active_at').defaultNow(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Recycle bin — see `schemas/trash.ts`. */
    ...softDeleteColumns(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('threads_client_id_user_id_unique').on(t.clientId, t.userId),
    index('threads_user_id_idx').on(t.userId),
    index('threads_topic_id_idx').on(t.topicId),
    index('threads_type_idx').on(t.type),
    index('threads_agent_id_idx').on(t.agentId),
    index('threads_group_id_idx').on(t.groupId),
    index('threads_parent_thread_id_idx').on(t.parentThreadId),
    index('threads_workspace_id_idx').on(t.workspaceId),
  ],
);

export type NewThread = typeof threads.$inferInsert;
export type ThreadItem = typeof threads.$inferSelect;
// Explicit enum/jsonb overrides: plain createInsertSchema(threads) hits TS2589
// (excessively deep instantiation) under Zod 4 because of self-ref parentThreadId
// plus multi-value text enums; overrides keep inference shallow and correct.
// Preserve insert nullability: `type` is notNull (required), `status` is nullable.
// Enum values come from THREAD_TYPE / THREAD_STATUS so column def and schema can't drift.
export const insertThreadSchema = createInsertSchema(threads, {
  metadata: z.custom<ThreadMetadata>().optional(),
  status: z.enum(THREAD_STATUS).nullish(),
  type: z.enum(THREAD_TYPE),
});

// Prefer createUpdateSchema over insertThreadSchema.partial() — .partial() on the
// insert schema still blows the instantiation depth limit (TS2589) under Zod 4.
// All refined fields must be optional: bare z.enum refinements are NOT auto-wrapped
// by createUpdateSchema and would require type/status on every partial update.
export const updateThreadSchema = createUpdateSchema(threads, {
  metadata: z.custom<ThreadMetadata>().optional(),
  status: z.enum(THREAD_STATUS).nullish(),
  type: z.enum(THREAD_TYPE).optional(),
});

/**
 * Document-Topic association table - Implements many-to-many relationship between documents and topics
 */
export const topicDocuments = pgTable(
  'topic_documents',
  {
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),

    topicId: text('topic_id')
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),

    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.documentId, t.topicId] }),
    index('topic_documents_user_id_idx').on(t.userId),
    index('topic_documents_topic_id_idx').on(t.topicId),
    index('topic_documents_document_id_idx').on(t.documentId),
    index('topic_documents_workspace_id_idx').on(t.workspaceId),
  ],
);

export type NewTopicDocument = typeof topicDocuments.$inferInsert;
export type TopicDocumentItem = typeof topicDocuments.$inferSelect;

/**
 * Topic sharing table - Manages public sharing links for topics
 */
export const topicShares = pgTable(
  'topic_shares',
  {
    id: text('id').$defaultFn(generateShareToken).primaryKey(),

    topicId: text('topic_id')
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),

    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    visibility: text('visibility').default('private').notNull(), // 'private' | 'link'

    pageViewCount: integer('page_view_count').default(0).notNull(),

    ...timestamps,
  },
  (t) => [
    uniqueIndex('topic_shares_topic_id_unique').on(t.topicId),
    index('topic_shares_user_id_idx').on(t.userId),
    index('topic_shares_workspace_id_idx').on(t.workspaceId),
  ],
);

export type NewTopicShare = typeof topicShares.$inferInsert;
export type TopicShareItem = typeof topicShares.$inferSelect;
