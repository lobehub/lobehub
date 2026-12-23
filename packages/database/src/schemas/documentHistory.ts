import { index, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';

import { createNanoId } from '../utils/idGenerator';
import { timestamptz, varchar255 } from './_helpers';
import { documents } from './file';
import { users } from './user';
import { workspaces } from './workspace';

export const documentHistories = pgTable(
  'document_histories',
  {
    id: varchar255('id')
      .$defaultFn(() => createNanoId(18)())
      .primaryKey(),

    documentId: varchar255('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    /** Inline editor body; `NULL` when the version's body lives at `body_key`. */
    editorData: jsonb('editor_data').$type<Record<string, any>>(),
    /** Object-storage key of a version body too large to keep inline. */
    bodyKey: text('body_key'),
    /** Serialized size of the body stored at `body_key`, in bytes. */
    bodyBytes: integer('body_bytes'),
    saveSource: text('save_source', {
      enum: ['autosave', 'manual', 'restore', 'system', 'llm_call'],
    }).notNull(),
    /** Everyone whose edits this version records; `user_id` holds the first of them. */
    editorIds: text('editor_ids').array(),
    /** Agent run that produced an `llm_call` version; one version per run. */
    operationId: text('operation_id'),
    agentId: text('agent_id'),
    savedAt: timestamptz('saved_at').notNull(),
  },
  (table) => [
    index('document_histories_document_id_idx').on(table.documentId),
    index('document_histories_user_id_idx').on(table.userId),
    index('document_histories_workspace_id_idx').on(table.workspaceId),
    index('document_histories_saved_at_idx').on(table.savedAt),
  ],
);

export type DocumentHistoryItem = typeof documentHistories.$inferSelect;
export type NewDocumentHistory = typeof documentHistories.$inferInsert;
