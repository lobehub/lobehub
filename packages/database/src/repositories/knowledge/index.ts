import {
  AGENT_ARTIFACT_SOURCE_TYPES,
  AGENT_TOOL_RESULTS_DIR_NAME,
  CUSTOM_DOCUMENT_FILE_TYPE,
  CUSTOM_FOLDER_FILE_TYPE,
  HTML_DOCUMENT_FILE_TYPE,
  MARKDOWN_MIME_TYPES,
  RESOURCE_CONTENT_PREVIEW_SOURCE_LENGTH,
} from '@lobechat/const';
import type { FileRefType, FileUploader, QueryFileListParams } from '@lobechat/types';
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

import { DocumentModel } from '../../models/document';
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
import { notDeletedFromAgentSpace } from '../../utils/agentSpaceOwnership';
import { notAgentShareDocument } from '../../utils/documentVisibility';
import { buildDocumentCategoryFilter, buildFileCategoryFilter } from '../../utils/fileTypeCategory';
import {
  currentWorkFile,
  libraryOwnedFile,
  notAgentShareFile,
  ownChatAttachment,
} from '../../utils/fileVisibility';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { findFolderPaths } from './folderPaths';
import { naturalNameKey } from './naturalSort';
import {
  inspectDocumentTree as inspectTree,
  type KnowledgeTreeHealth,
  reRootUnreachableDocuments as reRootTree,
} from './treeHealth';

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

/** Largest page read in two steps; see `pageRows`. */
const MAX_TWO_STEP_PAGE = 1000;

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
  /** Location from the library root (`okx/spot/rest.md`). Set by `includePath`, never at the root. */
  path?: string;
  /** What a file row belongs to (`null`: library material); always `null` for documents. */
  refType?: FileRefType | null;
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
  refType: row.refType,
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
   * acceptance evidence by source and visitor attachments by provenance. Files
   * an agent delivered as a Work are listed whatever source stored them.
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
            this.deliveredFile(),
          ),
      notAgentShareFile(f.metadata),
    );

  private deliveredFile = () => currentWorkFile(this.db, this.scope(), f);

  /**
   * What the library lists outside a knowledge base: the user's own material,
   * and files an agent delivered. A delivered file's ref is the message that
   * produced it, so the ref alone would file it under attachments only.
   */
  private libraryFile = () => or(libraryOwnedFile(f.refType), this.deliveredFile());

  /** Ownership, minus what an Agent Share visitor produced: that belongs to the visitor. */
  private documentScope = () =>
    and(buildWorkspaceWhere(this.scope(), d), notAgentShareDocument(d.metadata));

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
   * One page of the two arms. The columns a row shows (content preview, child
   * and library lookups) cost far more than its sort keys, and a single
   * statement computes them for every row it sorts, not just the page. So the
   * page is picked first, by a select of keys only that leaves those columns
   * unevaluated, and the full rows are read for the picked ones alone.
   */
  private pageRows = async (
    fileArm: (extra?: SQL) => ReturnType<KnowledgeRepo['fileArm']>,
    documentArm: (extra?: SQL) => ReturnType<KnowledgeRepo['documentArm']>,
    { limit, offset = 0, orderBy }: { limit: number; offset?: number; orderBy: SQL[] },
  ): Promise<KnowledgeRow[]> => {
    // COLLATE is an ORDER BY expression, so sort outside the UNION.
    const resources = unionAll(fileArm(), documentArm()).as('resources');
    // A read of the whole listing gains nothing, and its ids would not fit in one statement.
    if (limit > MAX_TWO_STEP_PAGE)
      return this.db
        .select()
        .from(resources)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset);

    const page = await this.db
      .select({ fileId: resources.fileId, id: resources.id, sourceType: resources.sourceType })
      .from(resources)
      .orderBy(...orderBy)
      .limit(limit)
      .offset(offset);
    if (page.length === 0) return [];

    const fileIds = page.flatMap((row) =>
      row.sourceType === 'file' && row.fileId ? [row.fileId] : [],
    );
    const documentIds = page.flatMap((row) => (row.sourceType === 'document' ? [row.id] : []));
    const rows = await unionAll(
      fileArm(fileIds.length > 0 ? inArray(f.id, fileIds) : sql`false`),
      documentArm(documentIds.length > 0 ? inArray(d.id, documentIds) : sql`false`),
    );

    const key = (row: { id: string; sourceType: string }) => `${row.sourceType}:${row.id}`;
    const byKey = new Map(rows.map((row) => [key(row), row]));
    return page.flatMap((row) => byKey.get(key(row)) ?? []);
  };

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
    includePath = false,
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

    const fileArm = (extra?: SQL) =>
      this.fileArm(
        [
          extra,
          ...this.commonFilters(shared, {
            names: [f.name],
            parentId: f.parentId,
            userId: f.userId,
            visibility: f.visibility,
          }),
          this.fileCategoryFilter(category),
          this.fileSourceFilter(sourceFilter),
          knowledgeBaseId ? undefined : this.libraryFile(),
          // Exclude files in knowledge base if needed
          !knowledgeBaseId && !showFilesInKnowledgeBase ? this.notInAnyKnowledgeBase() : undefined,
          !knowledgeBaseId && excludeKnowledgeBaseIds?.length
            ? this.notInKnowledgeBases(excludeKnowledgeBaseIds)
            : undefined,
          // A page created in the library keeps its file row while it is in the agent's trash.
          knowledgeBaseId ? notDeletedFromAgentSpace(this.db, d) : undefined,
        ],
        knowledgeBaseId,
        sourceFilter,
        includeContent,
        includeContentPreview,
      );

    const documentArm = (extra?: SQL) =>
      this.documentArm(
        [
          extra,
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
          knowledgeBaseId ? notDeletedFromAgentSpace(this.db, d) : undefined,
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

    const rows = await this.pageRows(fileArm, documentArm, {
      limit,
      offset,
      orderBy: this.resourceOrderBy(sortType, sorter, Boolean(knowledgeBaseId)),
    });

    const items = rows.map(toKnowledgeItem);
    if (!includePath) return items;

    const folders = await findFolderPaths(this.db, this.scope(), {
      ids: items.map(({ id }) => id),
      knowledgeBaseIds: knowledgeBaseId ? [knowledgeBaseId] : undefined,
    });
    return items.map((item) => {
      const folder = folders.get(item.id);
      return folder ? { ...item, path: folder + item.name } : item;
    });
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
        this.libraryFile(),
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

    const fileArm = (extra?: SQL) =>
      this.fileArm(
        [
          extra,
          creatorFilter(f.userId),
          this.libraryFile(),
          this.fileCategoryFilter(FilesTabs.Documents),
          excludeKnowledgeBaseIds?.length
            ? this.notInKnowledgeBases(excludeKnowledgeBaseIds)
            : undefined,
        ],
        undefined,
        undefined,
        false,
      );

    const documentArm = (extra?: SQL) =>
      this.documentArm(
        [
          extra,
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

    const rows = await this.pageRows(fileArm, documentArm, {
      limit,
      orderBy: [this.orderBy(SortType.Desc, 'updatedAt')],
    });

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
        return or(inArray(f.source, AI_GENERATED_FILE_SOURCES), this.deliveredFile());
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

  /** Rows the library root cannot reach (orphans and cycles); see `treeHealth`. */
  inspectDocumentTree = (knowledgeBaseId: string): Promise<KnowledgeTreeHealth> =>
    inspectTree(this.db, {
      knowledgeBaseId,
      scope: buildWorkspaceWhere(this.scope(), documents),
    });

  /** Re-root the rows `inspectDocumentTree` reports; see `treeHealth`. */
  reRootUnreachableDocuments = (knowledgeBaseId: string): Promise<{ repaired: number }> =>
    reRootTree(this.db, {
      knowledgeBaseId,
      scope: buildWorkspaceWhere(this.scope(), documents),
    });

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
