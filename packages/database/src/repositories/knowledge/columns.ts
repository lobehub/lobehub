import {
  CUSTOM_DOCUMENT_FILE_TYPE,
  MARKDOWN_MIME_TYPES,
  RESOURCE_CONTENT_PREVIEW_SOURCE_LENGTH,
} from '@lobechat/const';
import type { FileRefType } from '@lobechat/types';
import { eq, ilike, inArray, or, sql } from 'drizzle-orm';

import { knowledgeBaseFiles, users } from '../../schemas';
import { naturalNameKey } from './naturalSort';
import { d, f } from './tables';

const fileNeedsContentPreview = or(
  eq(f.fileType, CUSTOM_DOCUMENT_FILE_TYPE),
  eq(f.fileType, 'article'),
  ilike(f.fileType, 'text/html%'),
  inArray(f.fileType, MARKDOWN_MIME_TYPES),
  ilike(f.name, '%.md'),
  ilike(f.name, '%.markdown'),
);

const documentNeedsContentPreview = or(
  eq(d.fileType, CUSTOM_DOCUMENT_FILE_TYPE),
  eq(d.fileType, 'article'),
  ilike(d.fileType, 'text/html%'),
  inArray(d.fileType, MARKDOWN_MIME_TYPES),
  ilike(d.filename, '%.md'),
  ilike(d.filename, '%.markdown'),
);

/**
 * The two arms of the resource UNION.
 *
 * A UNION matches columns by position, so the arms must expose the same keys in
 * the same order and with compatible types. Keeping them as two literals side
 * by side (rather than generating them) makes a mismatch visible in review; TS
 * catches it at the `unionAll` call either way.
 *
 * Plain column references carry their own output name (`f.chunk_task_id` →
 * `chunk_task_id`), which is what the sort keys reference — `ORDER BY` on a set
 * operation can only name an output column. Only fields whose output name has
 * to differ from the source column, or that are expressions, get an explicit
 * `.as()`: `f.id` would otherwise collide with the `id` column, and every
 * `users` column would land under its bare name.
 */
export const fileArmColumns = {
  chunkTaskId: f.chunkTaskId,
  content: d.content,
  contentPreviewSource: sql<string | null>`NULL::text`.as('content_preview_source'),
  createdAt: f.createdAt,
  createdByAgentId: d.createdByAgentId,
  documentId: sql<string | null>`${d.id}`.as('document_id'),
  editorData: d.editorData,
  embeddingTaskId: f.embeddingTaskId,
  fileId: sql<string | null>`${f.id}`.as('file_id'),
  fileType: f.fileType,
  folderRank: sql<number>`CASE WHEN ${f.fileType} = 'custom/folder' THEN 0 ELSE 1 END`.as(
    'folder_rank',
  ),
  // A file that backs a derived page is addressed by the page id.
  id: sql<string>`COALESCE(${d.id}, ${f.id})`.as('id'),
  knowledgeBaseIds: sql<
    string[]
  >`ARRAY(SELECT ${knowledgeBaseFiles.knowledgeBaseId} FROM ${knowledgeBaseFiles} WHERE ${knowledgeBaseFiles.fileId} = ${f.id})`.as(
    'knowledge_base_ids',
  ),
  metadata: sql<Record<string, any> | null>`COALESCE(${d.metadata}, ${f.metadata})`.as('metadata'),
  name: f.name,
  naturalNameKey: naturalNameKey(f.name),
  refType: f.refType,
  size: f.size,
  slug: d.slug,
  sortOrder: sql<
    number | null
  >`CASE WHEN jsonb_typeof(COALESCE(${d.metadata}, ${f.metadata}) -> 'sortOrder') = 'number' THEN (COALESCE(${d.metadata}, ${f.metadata}) ->> 'sortOrder')::double precision ELSE NULL END`.as(
    'sort_order',
  ),
  sourceType: sql<'file' | 'document'>`'file'`.as('source_type'),
  updatedAt: f.updatedAt,
  uploaderAvatar: sql<string | null>`${users.avatar}`.as('uploader_avatar'),
  uploaderFullName: sql<string | null>`${users.fullName}`.as('uploader_full_name'),
  uploaderId: sql<string | null>`${users.id}`.as('uploader_id'),
  uploaderUsername: sql<string | null>`${users.username}`.as('uploader_username'),
  url: f.url,
  userId: f.userId,
  visibility: f.visibility,
};

export const fileArmSummaryColumns = (includeContentPreview: boolean) => ({
  ...fileArmColumns,
  content: sql<string | null>`NULL::text`.as('content'),
  contentPreviewSource: includeContentPreview
    ? sql<
        string | null
      >`CASE WHEN ${fileNeedsContentPreview} THEN LEFT(${d.content}, ${RESOURCE_CONTENT_PREVIEW_SOURCE_LENGTH}) ELSE NULL END`.as(
        'content_preview_source',
      )
    : sql<string | null>`NULL::text`.as('content_preview_source'),
  editorData: sql<Record<string, any> | null>`NULL::jsonb`.as('editor_data'),
});

export const documentArmColumns = {
  chunkTaskId: sql<string | null>`NULL::uuid`.as('chunk_task_id'),
  content: d.content,
  contentPreviewSource: sql<string | null>`NULL::text`.as('content_preview_source'),
  createdAt: d.createdAt,
  createdByAgentId: d.createdByAgentId,
  documentId: sql<string | null>`${d.id}`.as('document_id'),
  editorData: d.editorData,
  embeddingTaskId: sql<string | null>`NULL::uuid`.as('embedding_task_id'),
  fileId: d.fileId,
  fileType: d.fileType,
  folderRank: sql<number>`CASE WHEN ${d.fileType} = 'custom/folder' THEN 0 ELSE 1 END`.as(
    'folder_rank',
  ),
  id: d.id,
  knowledgeBaseIds: sql<
    string[]
  >`CASE WHEN ${d.knowledgeBaseId} IS NULL THEN ARRAY[]::text[] ELSE ARRAY[${d.knowledgeBaseId}] END`.as(
    'knowledge_base_ids',
  ),
  metadata: d.metadata,
  name: sql<string>`COALESCE(${d.title}, ${d.filename}, 'Untitled')`.as('name'),
  naturalNameKey: naturalNameKey(sql`COALESCE(${d.title}, ${d.filename}, 'Untitled')`),
  refType: sql<FileRefType | null>`NULL::text`.as('ref_type'),
  size: sql<number>`${d.totalCharCount}`.as('size'),
  slug: d.slug,
  sortOrder: sql<
    number | null
  >`CASE WHEN jsonb_typeof(${d.metadata} -> 'sortOrder') = 'number' THEN (${d.metadata} ->> 'sortOrder')::double precision ELSE NULL END`.as(
    'sort_order',
  ),
  sourceType: sql<'file' | 'document'>`'document'`.as('source_type'),
  updatedAt: d.updatedAt,
  uploaderAvatar: sql<string | null>`${users.avatar}`.as('uploader_avatar'),
  uploaderFullName: sql<string | null>`${users.fullName}`.as('uploader_full_name'),
  uploaderId: sql<string | null>`${users.id}`.as('uploader_id'),
  uploaderUsername: sql<string | null>`${users.username}`.as('uploader_username'),
  url: sql<string>`${d.source}`.as('url'),
  userId: d.userId,
  visibility: d.visibility,
};

export const documentArmSummaryColumns = (includeContentPreview: boolean) => ({
  ...documentArmColumns,
  content: sql<string | null>`NULL::text`.as('content'),
  contentPreviewSource: includeContentPreview
    ? sql<
        string | null
      >`CASE WHEN ${documentNeedsContentPreview} THEN LEFT(${d.content}, ${RESOURCE_CONTENT_PREVIEW_SOURCE_LENGTH}) ELSE NULL END`.as(
        'content_preview_source',
      )
    : sql<string | null>`NULL::text`.as('content_preview_source'),
  editorData: sql<Record<string, any> | null>`NULL::jsonb`.as('editor_data'),
});

/** One row as the UNION returns it, before it is shaped into a `KnowledgeItem`. */
export interface KnowledgeRow {
  chunkTaskId: string | null;
  content: string | null;
  contentPreviewSource: string | null;
  createdAt: Date;
  createdByAgentId: string | null;
  documentId: string | null;
  editorData: Record<string, any> | null;
  embeddingTaskId: string | null;
  fileId: string | null;
  fileType: string;
  folderRank: number;
  hasChildren: boolean;
  id: string;
  knowledgeBaseIds: string[] | null;
  metadata: Record<string, any> | null;
  name: string;
  naturalNameKey: string;
  refType: FileRefType | null;
  size: number;
  slug: string | null;
  sortOrder: number | null;
  sourceType: 'file' | 'document';
  updatedAt: Date;
  uploaderAvatar: string | null;
  uploaderFullName: string | null;
  uploaderId: string | null;
  uploaderUsername: string | null;
  url: string | null;
  userId: string | null;
  visibility: 'private' | 'public' | null;
}
