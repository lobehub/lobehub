import {
  AGENT_ARTIFACT_SOURCE_TYPES,
  AGENT_TOOL_RESULTS_DIR_NAME,
  CUSTOM_DOCUMENT_FILE_TYPE,
  CUSTOM_FOLDER_FILE_TYPE,
  HTML_DOCUMENT_FILE_TYPE,
  MARKDOWN_MIME_TYPES,
  RESOURCE_CONTENT_PREVIEW_SOURCE_LENGTH,
} from '@lobechat/const';
import type { FileUploader, QueryFileListParams } from '@lobechat/types';
import {
  AI_GENERATED_FILE_SOURCES,
  FileSource,
  FilesTabs,
  LIBRARY_HIDDEN_FILE_SOURCES,
  ResourceSourceFilter,
  SortType,
} from '@lobechat/types';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNull,
  ne,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias, type AnyPgColumn, unionAll } from 'drizzle-orm/pg-core';

import { DocumentModel, MAX_DOCUMENT_PARENT_WALK_DEPTH } from '../../models/document';
import { FileModel } from '../../models/file';
import {
  DOCUMENT_FOLDER_TYPE,
  documents,
  files,
  knowledgeBaseFiles,
  knowledgeBases,
  users,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { buildDocumentCategoryFilter, buildFileCategoryFilter } from '../../utils/fileTypeCategory';
import { notAgentShareFile, ownChatAttachment } from '../../utils/fileVisibility';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { naturalNameKey } from './naturalSort';

/**
 * Both UNION arms reach the same two tables, and the file arm joins `documents`
 * to pick up the derived page that backs a file — so the tables are aliased
 * once here and every predicate below is an ordinary typed drizzle condition.
 */
const f = alias(files, 'f');
const d = alias(documents, 'd');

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
const fileArmColumns = {
  chunkTaskId: f.chunkTaskId,
  content: d.content,
  contentPreviewSource: sql<string | null>`NULL::text`.as('content_preview_source'),
  createdAt: f.createdAt,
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

const fileArmSummaryColumns = (includeContentPreview: boolean) => ({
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

const documentArmColumns = {
  chunkTaskId: sql<string | null>`NULL::uuid`.as('chunk_task_id'),
  content: d.content,
  contentPreviewSource: sql<string | null>`NULL::text`.as('content_preview_source'),
  createdAt: d.createdAt,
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

const documentArmSummaryColumns = (includeContentPreview: boolean) => ({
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
interface KnowledgeRow {
  chunkTaskId: string | null;
  content: string | null;
  contentPreviewSource: string | null;
  createdAt: Date;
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

/** Sort keys the client may pass, mapped to the UNION's output column names. */
const SORTABLE_COLUMNS: Record<string, string> = {
  createdAt: 'created_at',
  name: 'name',
  size: 'size',
  updatedAt: 'updated_at',
};

export interface ReorderKnowledgeItemsParams {
  dragIds: string[];
  knowledgeBaseId: string;
  parentId: string | null;
  position: 'before' | 'after';
  sorter?: string;
  sortType?: string;
  targetId: string;
}

export interface KnowledgeItem {
  chunkTaskId?: string | null;
  content?: string | null;
  /** Bounded raw source used only to generate a list preview on the server. */
  contentPreviewSource?: string | null;
  createdAt: Date;
  documentId?: string | null;
  editorData?: Record<string, any> | null;
  embeddingTaskId?: string | null;
  fileId?: string | null;
  fileType: string;
  /**
   * Whether any document or file row names this row as its parent. Folders are
   * containers either way; this is what lets a document that holds other
   * documents expand in the tree.
   */
  hasChildren?: boolean;
  id: string;
  /** Knowledge bases the row is filed into (empty when it lives outside every base). */
  knowledgeBaseIds?: string[];
  metadata?: Record<string, any> | null;
  name: string;
  size: number;
  slug?: string | null;
  /**
   * Source type to distinguish between files and documents
   * - 'file': from files table
   * - 'document': from documents table
   */
  sourceType: 'file' | 'document';
  updatedAt: Date;
  uploader?: FileUploader | null;
  url?: string;
  /** Workspace creator id (used by UI to decide if current user owns the row). */
  userId?: string | null;
  /**
   * Workspace visibility. `null` when querying in personal mode (column is
   * ignored). UI uses this together with `userId` to surface the lock icon
   * and the publish-to-workspace affordance.
   */
  visibility?: 'private' | 'public' | null;
}

/**
 * Kind of row a recent query is after:
 * - `file` — uploaded files, excluding the file rows that back a derived page
 * - `page` — derived pages / notes, excluding folders
 */
export type RecentItemKind = 'file' | 'page';

interface KnowledgeQueryParams extends QueryFileListParams {
  /** Restrict the result set to rows created by a specific workspace member. */
  creatorUserId?: string;
  /**
   * Server-derived list of restricted knowledge bases the caller may not
   * browse (resource-permission `use` level). Content linked to these KBs is
   * dropped from cross-KB listings; never populated from client input.
   */
  excludeKnowledgeBaseIds?: string[];
  /**
   * Include full document bodies in the result. List and bulk-operation callers
   * should disable this and load content through the document detail endpoint.
   */
  includeContent?: boolean;
  /** Select a bounded content prefix for server-side preview generation. */
  includeContentPreview?: boolean;
}

/**
 * `metadata` is the one column still selected through an expression (the file
 * arm coalesces the page's metadata over the file's), so it skips drizzle's
 * jsonb decoder and the drivers disagree on what they hand back — neon returns
 * a string, node-postgres a parsed object. Everything else is a plain column
 * and arrives already decoded.
 */
const toJson = (value: unknown): Record<string, any> | null => {
  if (typeof value !== 'string') return (value as Record<string, any> | null) ?? null;

  try {
    return JSON.parse(value);
  } catch (e) {
    console.error('[KnowledgeRepo] Failed to parse JSON column:', e);
    return null;
  }
};

const toKnowledgeItem = (row: KnowledgeRow): KnowledgeItem => ({
  chunkTaskId: row.chunkTaskId,
  content: row.content,
  ...(row.contentPreviewSource ? { contentPreviewSource: row.contentPreviewSource } : {}),
  createdAt: row.createdAt,
  documentId: row.documentId,
  editorData: row.editorData,
  embeddingTaskId: row.embeddingTaskId,
  fileId: row.fileId,
  fileType: row.fileType,
  hasChildren: Boolean(row.hasChildren),
  id: row.id,
  knowledgeBaseIds: row.knowledgeBaseIds ?? [],
  metadata: toJson(row.metadata),
  name: row.name,
  size: Number(row.size),
  slug: row.slug,
  sourceType: row.sourceType,
  updatedAt: row.updatedAt,
  uploader: row.uploaderId
    ? {
        avatar: row.uploaderAvatar,
        fullName: row.uploaderFullName,
        id: row.uploaderId,
        username: row.uploaderUsername,
      }
    : null,
  url: row.url ?? undefined,
  userId: row.userId,
  visibility: row.visibility,
});

/**
 * Resources Repository - combines files and documents into a unified interface
 */
export class KnowledgeRepo {
  private userId: string;
  private db: LobeChatDatabase;
  private fileModel: FileModel;
  private documentModel: DocumentModel;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.db = db;
    this.workspaceId = workspaceId;
    this.fileModel = new FileModel(db, userId, workspaceId);
    this.documentModel = new DocumentModel(db, userId, workspaceId);
  }

  private scope = () => ({ userId: this.userId, workspaceId: this.workspaceId });

  /**
   * Scope predicate every file listing shares: ownership plus the exclusion of
   * acceptance evidence by source and visitor attachments by provenance.
   *
   * Asking for `acceptance` opts out of only that source filter. Agent-share
   * provenance remains an access boundary for every ordinary resource read.
   */
  private fileScope = (sourceFilter?: ResourceSourceFilter) =>
    and(
      buildWorkspaceWhere(this.scope(), f),
      sourceFilter === ResourceSourceFilter.Acceptance
        ? undefined
        : or(
            isNull(f.source),
            notInArray(f.source, LIBRARY_HIDDEN_FILE_SOURCES),
            ownChatAttachment(f.source, f.userId, this.userId),
          ),
      notAgentShareFile(f.metadata),
    );

  private documentScope = () => buildWorkspaceWhere(this.scope(), d);

  /**
   * `has_children` for one arm. It depends on the caller's scope, so it can't
   * live in the static column literals; both arms append it last, which keeps
   * the UNION positions aligned. Children always point at a document id, so the
   * file arm passes its joined page id (NULL when the file backs no page, and
   * then nothing can be under it).
   *
   * The children are scoped like any read (ownership, visibility, trash) but
   * not by the listing's other filters, so a child the listing itself would
   * hide (another knowledge base, a hidden source) still counts.
   */
  private hasChildrenColumn = (parentDocumentId: AnyPgColumn) =>
    sql<boolean>`${or(
      exists(
        this.db
          .select({ one: sql`1` })
          .from(documents)
          .where(
            and(
              eq(documents.parentId, parentDocumentId),
              buildWorkspaceWhere(this.scope(), documents),
            ),
          ),
      ),
      exists(
        this.db
          .select({ one: sql`1` })
          .from(files)
          .where(
            and(eq(files.parentId, parentDocumentId), buildWorkspaceWhere(this.scope(), files)),
          ),
      ),
    )}`.as('has_children');

  /**
   * Narrow a workspace-scoped list to one Resources mode. Personal rows are
   * already owner-scoped and deliberately ignore the mode filter.
   */
  private visibilityFilter = (
    visibility: QueryFileListParams['visibility'],
    column: AnyPgColumn,
  ): SQL | undefined => {
    if (!this.workspaceId || !visibility) return undefined;

    return visibility === 'private'
      ? eq(column, 'private')
      : (or(eq(column, 'public'), isNull(column)) as SQL);
  };

  /**
   * Filters shared by both arms. `visibility` narrows the ownership-scoped pool;
   * rows predating the column count as public.
   */
  private commonFilters = (
    { creatorUserId, parentId, q, visibility }: KnowledgeQueryParams,
    cols: {
      names: AnyPgColumn[];
      parentId: AnyPgColumn;
      userId: AnyPgColumn;
      visibility: AnyPgColumn;
    },
  ): (SQL | undefined)[] => [
    creatorUserId ? eq(cols.userId, creatorUserId) : undefined,
    parentId === undefined
      ? undefined
      : parentId === null
        ? isNull(cols.parentId)
        : eq(cols.parentId, parentId),
    q ? or(...cols.names.map((name) => ilike(name, `%${q}%`))) : undefined,
    this.visibilityFilter(visibility, cols.visibility),
  ];

  private fileArm = (
    where: (SQL | undefined)[],
    knowledgeBaseId?: string,
    sourceFilter?: ResourceSourceFilter,
    includeContent: boolean = true,
    includeContentPreview: boolean = false,
  ) => {
    const columns = {
      ...(includeContent ? fileArmColumns : fileArmSummaryColumns(includeContentPreview)),
      hasChildren: this.hasChildrenColumn(d.id),
    };
    let query = this.db.select(columns).from(f).$dynamic();

    if (knowledgeBaseId) {
      query = query.innerJoin(
        knowledgeBaseFiles,
        and(
          eq(knowledgeBaseFiles.fileId, f.id),
          eq(knowledgeBaseFiles.knowledgeBaseId, knowledgeBaseId),
        ),
      );
    }

    return (
      query
        // Scope the joined document exactly as a direct read would. The file row
        // itself is legitimately listed under `fileScope`, but its derived page
        // can be scoped tighter (a creator-private document behind a
        // workspace-public file); handing out that page's id makes the library
        // list an entry that 404s the moment a member clicks it. Left join, so
        // the file keeps its row and simply carries no page to open.
        .leftJoin(d, and(eq(d.fileId, f.id), this.documentScope()))
        .leftJoin(users, eq(users.id, f.userId))
        .where(and(this.fileScope(sourceFilter), ...where))
    );
  };

  /**
   * `includeAgentArtifacts` is the only opt-out from hiding machine-generated
   * rows (`agent` / `agent-signal`): a knowledge-base listing shows exactly the
   * rows the user filed into that base, agent artifacts included. Every other
   * listing keeps them out — they are working files of the agent runtime, not
   * library content, and they arrive by the hundreds.
   */
  private documentArm = (
    where: (SQL | undefined)[],
    includeContent: boolean = true,
    includeContentPreview: boolean = false,
    includeAgentArtifacts: boolean = false,
  ) =>
    this.db
      .select({
        ...(includeContent ? documentArmColumns : documentArmSummaryColumns(includeContentPreview)),
        hasChildren: this.hasChildrenColumn(d.id),
      })
      .from(d)
      .leftJoin(users, eq(users.id, d.userId))
      .where(
        and(
          this.documentScope(),
          ne(d.sourceType, 'file'),
          includeAgentArtifacts
            ? undefined
            : notInArray(d.sourceType, [...AGENT_ARTIFACT_SOURCE_TYPES]),
          ...where,
        ),
      );

  /**
   * Query combined results from files and documents tables
   */
  async query({
    category,
    creatorUserId,
    q,
    sortType,
    sorter,
    excludeKnowledgeBaseIds,
    includeContent = true,
    includeContentPreview = false,
    filesOnly,
    knowledgeBaseId,
    showFilesInKnowledgeBase,
    parentId,
    limit = 50,
    offset = 0,
    sourceFilter,
    visibility,
  }: KnowledgeQueryParams = {}): Promise<KnowledgeItem[]> {
    // If parentId is provided, check if it's a slug and resolve it to an ID
    let resolvedParentId = parentId;
    if (parentId) {
      // Try to find a document with this slug
      const docBySlug = await this.documentModel.findBySlug(parentId);
      if (docBySlug) {
        resolvedParentId = docBySlug.id;
      }
      // Otherwise assume it's already an ID
    }

    // Visibility filter is only meaningful in workspace mode. Personal-mode
    // rows have `visibility` set to the schema default and are already fully
    // scoped by `workspace_id IS NULL AND user_id = caller`.
    const shared: KnowledgeQueryParams = {
      creatorUserId,
      parentId: resolvedParentId,
      q,
      visibility: this.workspaceId ? visibility : undefined,
    };

    const fileArm = this.fileArm(
      [
        ...this.commonFilters(shared, {
          names: [f.name],
          parentId: f.parentId,
          userId: f.userId,
          visibility: f.visibility,
        }),
        this.fileCategoryFilter(category),
        this.fileSourceFilter(sourceFilter),
        // Exclude files in knowledge base if needed
        !knowledgeBaseId && !showFilesInKnowledgeBase ? this.notInAnyKnowledgeBase() : undefined,
        !knowledgeBaseId && excludeKnowledgeBaseIds?.length
          ? this.notInKnowledgeBases(excludeKnowledgeBaseIds)
          : undefined,
      ],
      knowledgeBaseId,
      sourceFilter,
      includeContent,
      includeContentPreview,
    );

    const documentArm = this.documentArm(
      [
        ...this.commonFilters(shared, {
          names: [d.title, d.filename],
          parentId: d.parentId,
          userId: d.userId,
          visibility: d.visibility,
        }),
        this.documentCategoryFilter(category),
        this.documentSourceFilter(sourceFilter),
        // Inside a knowledge base only standalone rows (folders and notes with no
        // backing file) belong to the document arm — documents that do have a file
        // already come back through the file arm.
        knowledgeBaseId ? isNull(d.fileId) : undefined,
        knowledgeBaseId ? eq(d.knowledgeBaseId, knowledgeBaseId) : undefined,
        // An agent's space holds its archive folder too, which is runtime data.
        // Matching provenance keeps a user's own folder of the same name visible.
        knowledgeBaseId
          ? sql`NOT (${d.filename} IS NOT DISTINCT FROM ${AGENT_TOOL_RESULTS_DIR_NAME} AND ${inArray(d.sourceType, [...AGENT_ARTIFACT_SOURCE_TYPES])})`
          : undefined,
        !knowledgeBaseId && excludeKnowledgeBaseIds?.length
          ? or(isNull(d.knowledgeBaseId), notInArray(d.knowledgeBaseId, excludeKnowledgeBaseIds))
          : undefined,
        // The drive lists uploaded files plus the folders that hold them: a folder
        // row is the only way into its children, so dropping it strands every
        // nested file. Pages still live in their own sidebar sections, and this
        // filter is what keeps them out of the drive.
        filesOnly ? eq(d.fileType, CUSTOM_FOLDER_FILE_TYPE) : undefined,
      ],
      includeContent,
      includeContentPreview,
      Boolean(knowledgeBaseId),
    );

    // COLLATE is an ORDER BY expression, so sort outside the UNION.
    const rows = await this.db
      .select()
      .from(unionAll(fileArm, documentArm).as('resources'))
      .orderBy(...this.resourceOrderBy(sortType, sorter, Boolean(knowledgeBaseId)))
      .limit(limit)
      .offset(offset);

    return rows.map(toKnowledgeItem);
  }

  /**
   * Query recent items (files and documents)
   * Returns the most recently updated items
   *
   * `kind` narrows the result to uploaded files or derived pages. The narrowing
   * has to happen inside SQL: filtering the combined list afterwards lets
   * `LIMIT` truncate away every row of the wanted kind — a burst of uploads
   * left the resource home with an empty "recent pages" section.
   */
  async queryRecent(
    limit: number = 12,
    kind?: RecentItemKind,
    visibility?: QueryFileListParams['visibility'],
  ): Promise<KnowledgeItem[]> {
    const fileArm = this.fileArm(
      [
        this.notInAnyKnowledgeBase(),
        this.visibilityFilter(visibility, f.visibility),
        // Derived pages live in the documents table; their backing file row is not
        // a file the user uploaded, so it never belongs to the file list.
        kind === 'file' ? ne(f.fileType, CUSTOM_DOCUMENT_FILE_TYPE) : undefined,
      ],
      undefined,
      undefined,
      false,
    );

    const documentArm = this.documentArm(
      [
        isNull(d.knowledgeBaseId),
        this.visibilityFilter(visibility, d.visibility),
        // Folders are containers, not pages.
        kind === 'page' ? ne(d.fileType, CUSTOM_FOLDER_FILE_TYPE) : undefined,
      ],
      false,
    );

    const recent =
      kind === 'file' ? fileArm : kind === 'page' ? documentArm : unionAll(fileArm, documentArm);

    const rows = await recent.orderBy(this.orderBy(SortType.Desc, 'updatedAt')).limit(limit);

    return rows.map(toKnowledgeItem);
  }

  /**
   * The Docs home list: pages (rich text and HTML artifacts) and uploaded documents (pdf / office / text; no
   * media, raw data or page-backing rows) together, newest update first,
   * wherever they live (a knowledge base or not; rows carry `knowledgeBaseIds`
   * for the location column). `creator` narrows to the caller's own rows
   * (`self`) or to what other workspace members shared (`others`); private rows
   * of other members never pass the ownership scope in the first place. All
   * exclusions run in SQL, so `limit` is never eaten by rows filtered later.
   */
  async queryHomeItems({
    creator,
    excludeKnowledgeBaseIds,
    limit = 50,
  }: {
    creator?: 'others' | 'self';
    excludeKnowledgeBaseIds?: string[];
    limit?: number;
  } = {}): Promise<KnowledgeItem[]> {
    const creatorFilter = (column: AnyPgColumn) =>
      creator === 'self'
        ? eq(column, this.userId)
        : creator === 'others'
          ? ne(column, this.userId)
          : undefined;

    const fileArm = this.fileArm(
      [
        creatorFilter(f.userId),
        this.fileCategoryFilter(FilesTabs.Documents),
        excludeKnowledgeBaseIds?.length
          ? this.notInKnowledgeBases(excludeKnowledgeBaseIds)
          : undefined,
      ],
      undefined,
      undefined,
      false,
    );

    const documentArm = this.documentArm(
      [
        creatorFilter(d.userId),
        // HTML pages (artifacts) are pages too; leaving them out hid every
        // agent-written report from the list.
        inArray(d.fileType, [CUSTOM_DOCUMENT_FILE_TYPE, HTML_DOCUMENT_FILE_TYPE]),
        excludeKnowledgeBaseIds?.length
          ? or(isNull(d.knowledgeBaseId), notInArray(d.knowledgeBaseId, excludeKnowledgeBaseIds))
          : undefined,
      ],
      false,
    );

    const rows = await unionAll(fileArm, documentArm)
      .orderBy(this.orderBy(SortType.Desc, 'updatedAt'))
      .limit(limit);

    return rows.map(toKnowledgeItem);
  }

  /**
   * Delete item by id - routes to appropriate model based on sourceType
   */
  async deleteItem(id: string, sourceType: 'file' | 'document'): Promise<void> {
    if (sourceType === 'file') {
      await this.fileModel.delete(id);
    } else {
      await this.deleteDocumentWithRelations(id);
    }
  }

  /**
   * Batch delete items
   */
  async deleteMany(items: Array<{ id: string; sourceType: 'file' | 'document' }>): Promise<void> {
    const fileIds = items.filter((item) => item.sourceType === 'file').map((item) => item.id);
    const documentIds = items
      .filter((item) => item.sourceType === 'document')
      .map((item) => item.id);

    await Promise.all([
      fileIds.length > 0 ? this.fileModel.deleteMany(fileIds) : Promise.resolve(),
      documentIds.length > 0
        ? Promise.all(documentIds.map((id) => this.deleteDocumentWithRelations(id)))
        : Promise.resolve(),
    ]);
  }

  /**
   * Find item by id
   */
  async findById(id: string, sourceType: 'file' | 'document'): Promise<any> {
    if (sourceType === 'file') {
      return this.fileModel.findById(id);
    } else {
      return this.documentModel.findById(id);
    }
  }

  private deleteDocumentWithRelations = async (id: string): Promise<void> => {
    const document = await this.documentModel.findById(id);
    if (!document) return;

    if (document.fileType === DOCUMENT_FOLDER_TYPE) {
      const children = await this.db.query.documents.findMany({
        where: and(eq(documents.parentId, id), buildWorkspaceWhere(this.scope(), documents)),
      });

      for (const child of children) {
        await this.deleteDocumentWithRelations(child.id);
      }

      const childFiles = await this.db.query.files.findMany({
        where: and(eq(files.parentId, id), buildWorkspaceWhere(this.scope(), files)),
      });

      for (const file of childFiles) {
        await this.fileModel.delete(file.id);
      }
    }

    if (document.fileId) {
      await this.fileModel.delete(document.fileId);
    }

    await this.documentModel.delete(id);
  };

  private notInAnyKnowledgeBase = () =>
    notExists(this.db.select().from(knowledgeBaseFiles).where(eq(knowledgeBaseFiles.fileId, f.id)));

  /**
   * Drop files linked to any of the given knowledge bases. A file that also
   * belongs to an open KB is still dropped — hiding slightly more beats
   * leaking a restricted KB's content through a shared membership.
   */
  private notInKnowledgeBases = (knowledgeBaseIds: string[]) =>
    notExists(
      this.db
        .select()
        .from(knowledgeBaseFiles)
        .where(
          and(
            eq(knowledgeBaseFiles.fileId, f.id),
            inArray(knowledgeBaseFiles.knowledgeBaseId, knowledgeBaseIds),
          ),
        ),
    );

  private fileCategoryFilter = (category?: string): SQL | undefined => {
    if (!category || category === FilesTabs.All) return undefined;

    const filter = buildFileCategoryFilter(f.fileType, category as FilesTabs);
    if (filter === 'all') return undefined;
    // `false` drops the arm from the UNION — a category the table can't serve.
    return filter === 'none' ? sql`false` : filter;
  };

  /**
   * Origin narrowing on `files.source`. Uploads are defined by exclusion rather
   * than by `IS NULL` alone: an image pasted into the page editor carries
   * `page-editor` and is still something the user put there, so anything that
   * isn't machine-generated or foreign-owned counts as an upload.
   */
  private fileSourceFilter = (sourceFilter?: ResourceSourceFilter): SQL | undefined => {
    switch (sourceFilter) {
      case ResourceSourceFilter.Acceptance: {
        return eq(f.source, FileSource.Acceptance);
      }
      case ResourceSourceFilter.Generated: {
        return inArray(f.source, AI_GENERATED_FILE_SOURCES);
      }
      case ResourceSourceFilter.Uploaded: {
        return or(
          isNull(f.source),
          notInArray(f.source, [...AI_GENERATED_FILE_SOURCES, ...LIBRARY_HIDDEN_FILE_SOURCES]),
          ownChatAttachment(f.source, f.userId, this.userId),
        );
      }
      default: {
        return undefined;
      }
    }
  };

  /**
   * Origin is a file-level notion — documents have no `source` of this kind — so
   * any narrowing at all drops the document arm from the UNION. `all` leaves it
   * untouched.
   */
  private documentSourceFilter = (sourceFilter?: ResourceSourceFilter): SQL | undefined =>
    !sourceFilter || sourceFilter === ResourceSourceFilter.All ? undefined : sql`false`;

  /**
   * Document rows only surface under All and Pages; every file-oriented category
   * (Documents included) excludes the table entirely.
   */
  private documentCategoryFilter = (category?: string): SQL | undefined => {
    if (!category || category === FilesTabs.All) return undefined;

    const filter = buildDocumentCategoryFilter(d.fileType, category as FilesTabs);
    if (filter === 'all') return undefined;
    return filter === 'none' ? sql`false` : filter;
  };

  /**
   * Rows of one library that no walk from the library root can reach, split by
   * what strands them: a `parent_id` naming a row this library does not hold
   * (`orphan`), or a parent chain that only points at itself (`cycle`, a
   * one-row loop included). Either way the row — and everything under it — is
   * missing from every level of the tree while still sitting in the database,
   * which is what made the 2026-12-13 folder read as "nothing was imported".
   *
   * `unreachable` counts every row below those tops, children included, so a
   * banner can say how much is hidden rather than how many repairs are pending.
   * Every walk uses `UNION` and a depth cap: an inspection that hung on a
   * stored cycle could not be used to find the very thing it looks for.
   */
  inspectDocumentTree = async (
    knowledgeBaseId: string,
  ): Promise<{
    cycle: { id: string; name: string }[];
    orphan: { id: string; name: string; parentId: string }[];
    unreachable: number;
  }> => {
    const scope = buildWorkspaceWhere(this.scope(), documents);

    const result = await this.db.execute(sql`
      WITH RECURSIVE reachable (id) AS (
        SELECT documents.id
        FROM documents
        WHERE documents.knowledge_base_id = ${knowledgeBaseId}
          AND documents.parent_id IS NULL
          AND ${scope}
        UNION
        SELECT documents.id
        FROM documents
        JOIN reachable ON documents.parent_id = reachable.id
        WHERE documents.knowledge_base_id = ${knowledgeBaseId}
          AND ${scope}
      ),
      broken AS (
        SELECT
          documents.id,
          documents.parent_id,
          documents.title,
          documents.filename,
          EXISTS (
            SELECT 1
            FROM documents parent
            WHERE parent.id = documents.parent_id
              AND parent.knowledge_base_id = ${knowledgeBaseId}
          ) AS parent_present
        FROM documents
        LEFT JOIN reachable ON reachable.id = documents.id
        WHERE documents.knowledge_base_id = ${knowledgeBaseId}
          AND ${scope}
          AND reachable.id IS NULL
      ),
      walk (origin, id, parent_id, depth) AS (
        SELECT broken.id, broken.id, broken.parent_id, 1
        FROM broken
        UNION
        SELECT walk.origin, parent.id, parent.parent_id, walk.depth + 1
        FROM documents parent
        JOIN walk ON parent.id = walk.parent_id
        WHERE walk.depth < ${MAX_DOCUMENT_PARENT_WALK_DEPTH}
      )
      SELECT
        broken.id AS id,
        broken.parent_id AS parent_id,
        broken.title AS title,
        broken.filename AS filename,
        broken.parent_present AS parent_present,
        EXISTS (
          SELECT 1
          FROM walk
          WHERE walk.origin = broken.id
            AND walk.id = broken.id
            AND walk.depth > 1
        ) AS in_cycle
      FROM broken
    `);

    const rows = (
      Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])
    ) as {
      filename: string | null;
      id: string;
      in_cycle: boolean;
      parent_id: string | null;
      parent_present: boolean;
      title: string | null;
    }[];

    const cycle: { id: string; name: string }[] = [];
    const orphan: { id: string; name: string; parentId: string }[] = [];

    for (const row of rows) {
      const name = row.title ?? row.filename ?? row.id;
      if (row.in_cycle) {
        cycle.push({ id: row.id, name });
      } else if (row.parent_id && !row.parent_present) {
        // A parent this library does not hold. Anything else unreachable hangs
        // below one of these tops or below a cycle and comes back with it.
        orphan.push({ id: row.id, name, parentId: row.parent_id });
      }
    }

    return { cycle, orphan, unreachable: rows.length };
  };

  /**
   * Detach the rows that strand a library, so its root renders again without one
   * manual move per row. Orphans lose a parent this library does not hold; every
   * member of a loop loses its parent too, because breaking one link of a stored
   * loop is not something SQL can pick out without walking it. Children keep
   * their parent and come back with it.
   */
  reRootUnreachableDocuments = async (knowledgeBaseId: string): Promise<{ repaired: number }> => {
    const { cycle, orphan } = await this.inspectDocumentTree(knowledgeBaseId);
    const ids = [...new Set([...cycle.map((row) => row.id), ...orphan.map((row) => row.id)])];
    if (ids.length === 0) return { repaired: 0 };

    await this.db
      .update(documents)
      .set({ parentId: null })
      .where(
        and(
          eq(documents.knowledgeBaseId, knowledgeBaseId),
          inArray(documents.id, ids),
          buildWorkspaceWhere(this.scope(), documents),
        ),
      );

    return { repaired: ids.length };
  };

  /** Persist a sibling order without turning a move into a content edit. */
  reorderItems = async (params: ReorderKnowledgeItemsParams): Promise<{ success: boolean }> => {
    const { knowledgeBaseId } = params;
    return this.db.transaction(async (trx) => {
      const scope = { userId: this.userId, workspaceId: this.workspaceId };
      const [kb] = await trx
        .select({ id: knowledgeBases.id })
        .from(knowledgeBases)
        .where(
          and(eq(knowledgeBases.id, knowledgeBaseId), buildWorkspaceWhere(scope, knowledgeBases)),
        )
        .limit(1);
      if (!kb) return { success: false };

      const links = await trx
        .select({ fileId: knowledgeBaseFiles.fileId })
        .from(knowledgeBaseFiles)
        .where(
          and(
            eq(knowledgeBaseFiles.knowledgeBaseId, kb.id),
            buildWorkspaceWhere(scope, knowledgeBaseFiles),
          ),
        );
      const linkedFileIds = links.map((link) => link.fileId);
      const documentMembership = linkedFileIds.length
        ? or(
            eq(documents.knowledgeBaseId, knowledgeBaseId),
            inArray(documents.fileId, linkedFileIds),
          )
        : eq(documents.knowledgeBaseId, knowledgeBaseId);

      const siblings = await new KnowledgeRepo(
        trx as unknown as LobeChatDatabase,
        this.userId,
        this.workspaceId,
      ).query({
        includeContent: false,
        knowledgeBaseId: kb.id,
        limit: 1_000_000,
        parentId: params.parentId,
        sorter: params.sorter ?? 'custom',
        sortType: params.sortType ?? SortType.Asc,
      });
      // File-backed pages can be addressed by either their page or file ID.
      const byId = new Map<string, KnowledgeItem>();
      for (const sibling of siblings) {
        byId.set(sibling.id, sibling);
        if (sibling.fileId) byId.set(sibling.fileId, sibling);
      }
      const target = byId.get(params.targetId);
      if (!target) return { success: true };
      const dragged = [...new Set(params.dragIds.map((id) => byId.get(id)))].filter(
        (item): item is KnowledgeItem => !!item && item.id !== target.id,
      );
      const isFolder = (item: KnowledgeItem) => item.fileType === CUSTOM_FOLDER_FILE_TYPE;
      let moving = dragged.filter((item) => isFolder(item) === isFolder(target));
      let boundary = false;
      if (!moving.length) {
        const folders = siblings.filter(isFolder);
        const firstFile = siblings.find((item) => !isFolder(item));
        boundary =
          (isFolder(target) && params.position === 'after' && folders.at(-1)?.id === target.id) ||
          (!isFolder(target) && params.position === 'before' && firstFile?.id === target.id);
        if (!boundary) return { success: true };
        moving = dragged.filter((item) => isFolder(item) !== isFolder(target));
      }
      if (!moving.length) return { success: true };
      const movingIds = new Set(moving.map((item) => item.id));
      const folderGroup = siblings.filter((item) => isFolder(item) && !movingIds.has(item.id));
      const fileGroup = siblings.filter((item) => !isFolder(item) && !movingIds.has(item.id));
      const group = isFolder(moving[0]) ? folderGroup : fileGroup;
      const index = boundary
        ? isFolder(moving[0])
          ? group.length
          : 0
        : group.findIndex((item) => item.id === target.id) + (params.position === 'after' ? 1 : 0);
      group.splice(index, 0, ...moving);
      const documentOrders = [];
      const fileOrders = [];
      const linkedFiles = new Set(linkedFileIds);
      for (const [index, item] of [...folderGroup, ...fileGroup].entries()) {
        const sortOrder = (index + 1) * 1000;
        if (item.documentId)
          documentOrders.push(sql`(${item.documentId}::text, ${sortOrder}::int)`);
        if (item.fileId && linkedFiles.has(item.fileId)) {
          fileOrders.push(sql`(${item.fileId}::text, ${sortOrder}::int)`);
        }
      }
      // One statement per table, preserving both unrelated metadata and content timestamps.
      if (documentOrders.length) {
        await trx
          .update(documents)
          .set({
            metadata: sql`jsonb_set(COALESCE(${documents.metadata}, '{}'::jsonb), '{sortOrder}', to_jsonb(v.sort_order), true)`,
            updatedAt: documents.updatedAt,
          })
          .from(sql`(VALUES ${sql.join(documentOrders, sql`, `)}) AS v(id, sort_order)`)
          .where(
            and(
              eq(documents.id, sql`v.id`),
              documentMembership,
              buildWorkspaceWhere(scope, documents),
            ),
          );
      }
      if (fileOrders.length) {
        await trx
          .update(files)
          .set({
            metadata: sql`jsonb_set(COALESCE(${files.metadata}, '{}'::jsonb), '{sortOrder}', to_jsonb(v.sort_order), true)`,
            updatedAt: files.updatedAt,
          })
          .from(sql`(VALUES ${sql.join(fileOrders, sql`, `)}) AS v(id, sort_order)`)
          .where(and(eq(files.id, sql`v.id`), buildWorkspaceWhere(scope, files)));
      }
      return { success: true };
    });
  };

  private resourceOrderBy = (
    sortType?: string,
    sorter?: string,
    inKnowledgeBase = false,
  ): SQL[] => {
    const direction =
      (sortType?.toLowerCase() ?? (sorter === 'custom' ? SortType.Asc : SortType.Desc)) ===
      SortType.Asc
        ? asc
        : desc;
    const foldersFirst = asc(sql.raw('folder_rank'));
    const stableId = asc(sql.raw('id COLLATE "C"'));
    if (sorter === 'custom') {
      return [
        foldersFirst,
        sortType?.toLowerCase() === SortType.Desc
          ? sql`sort_order DESC NULLS LAST`
          : sql`sort_order ASC NULLS LAST`,
        direction(sql.raw('natural_name_key')),
        stableId,
      ];
    }
    if (sorter === 'name') {
      return [foldersFirst, direction(sql.raw('natural_name_key')), stableId];
    }
    const order = this.orderBy(sortType, sorter);
    return inKnowledgeBase
      ? [foldersFirst, order, direction(sql.raw('natural_name_key')), stableId]
      : [order, direction(sql.raw('natural_name_key')), stableId];
  };

  /**
   * Both halves of the sort have to be supplied to take effect — a `sorter`
   * without a `sortType` falls back to newest-first, as it always has.
   *
   * Use the query output names rather than source-table column references.
   * The value is looked up in `SORTABLE_COLUMNS`, never taken from the caller.
   */
  private orderBy = (sortType?: string, sorter?: string): SQL => {
    if (!sorter || !sortType || !(sorter in SORTABLE_COLUMNS)) return desc(sql.raw('created_at'));

    const direction = sortType.toLowerCase() === SortType.Asc ? asc : desc;

    return direction(sql.raw(SORTABLE_COLUMNS[sorter]));
  };
}
