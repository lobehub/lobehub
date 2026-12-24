import type {
  FileUsageCategory,
  FileUsageCleanupPreview,
  FileUsageCleanupTarget,
  FileUsageFilterParams,
  FileUsageItem,
  FileUsageListParams,
  FileUsageOrigin,
  FileUsageSlice,
  FileUsageSummary,
} from '@lobechat/types';
import {
  AI_GENERATED_FILE_SOURCES,
  FILE_USAGE_CATEGORIES,
  FILE_USAGE_ORIGINS,
  FileSource,
  FilesTabs,
} from '@lobechat/types';
import type { SQL } from 'drizzle-orm';
import { and, count, desc, eq, exists, inArray, lte, ne, or, sql, sum } from 'drizzle-orm';

import { files, knowledgeBaseFiles } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { buildFileCategoryFilter } from '../utils/fileTypeCategory';
import { libraryVisibleFile, notAgentShareFile, ownChatAttachment } from '../utils/fileVisibility';
import { buildWorkspaceWhere } from '../utils/workspace';

/** Where each source is reported; sources left out fall back to the storage path. */
const ORIGIN_BY_SOURCE: Partial<Record<FileSource, FileUsageOrigin>> = {
  [FileSource.Acceptance]: 'acceptance',
  [FileSource.AgentDocument]: 'agentDocument',
  [FileSource.Artboard]: 'artboard',
  [FileSource.Canvas]: 'canvas',
  [FileSource.Meeting]: 'meeting',
  [FileSource.PageEditor]: 'page',
  [FileSource.Skill]: 'skill',
  [FileSource.ToolResult]: 'tool',
  [FileSource.WorkVersion]: 'work',
  ...Object.fromEntries(AI_GENERATED_FILE_SOURCES.map((source) => [source, 'generation'])),
};

/**
 * Writers that store a file without a source, told apart by the key they
 * upload to: sandbox exports, browser screenshots and media an MCP tool returned.
 */
const ORIGIN_BY_PATH: [pattern: string, origin: FileUsageOrigin][] = [
  ['code-interpreter-exports/%', 'sandbox'],
  ['%/browser-screenshot-%', 'browser'],
  ['%/mcp/%', 'mcp'],
];

const categoryCase = () => {
  const when = (tab: FilesTabs, category: FileUsageCategory) =>
    sql`WHEN ${buildFileCategoryFilter(files.fileType, tab) as SQL} THEN ${category}`;

  return sql<FileUsageCategory>`CASE ${sql.join(
    [
      when(FilesTabs.Images, 'image'),
      when(FilesTabs.Videos, 'video'),
      when(FilesTabs.Audios, 'audio'),
      when(FilesTabs.Documents, 'document'),
    ],
    sql` `,
  )} ELSE 'other' END`;
};

const originCase = () =>
  sql<FileUsageOrigin>`CASE ${sql.join(
    [
      sql`WHEN NOT ${notAgentShareFile(files.metadata)} THEN 'shareVisitor'`,
      ...Object.entries(ORIGIN_BY_SOURCE).map(
        ([source, origin]) => sql`WHEN ${files.source} = ${source} THEN ${origin}`,
      ),
      ...ORIGIN_BY_PATH.map(
        ([pattern, origin]) => sql`WHEN ${files.url} LIKE ${pattern} THEN ${origin}`,
      ),
    ],
    sql` `,
  )} ELSE 'upload' END`;

/**
 * A file's stand-in for a viewer who may not have its id: one-way, so it picks
 * the row for a cleanup but cannot be turned into a link to the file.
 */
const fileKey = () => sql<string>`encode(sha256(convert_to(${files.id}, 'UTF8')), 'hex')`;

// Every value selected means no narrowing, so it skips the per-row CASE.
const narrows = <T>(selected: T[] | undefined, all: number): selected is T[] =>
  !!selected?.length && selected.length < all;

const matching = ({ categories, origins, userIds }: FileUsageFilterParams) =>
  and(
    narrows(categories, FILE_USAGE_CATEGORIES.length)
      ? inArray(categoryCase(), categories)
      : undefined,
    narrows(origins, FILE_USAGE_ORIGINS.length) ? inArray(originCase(), origins) : undefined,
    userIds?.length ? inArray(files.userId, userIds) : undefined,
  );

const addTo = <TKey extends string>(
  slices: Map<TKey, FileUsageSlice<TKey>>,
  key: TKey,
  row: { bytes: number; files: number },
) => {
  const slice = slices.get(key) ?? { bytes: 0, files: 0, key };
  slice.bytes += row.bytes;
  slice.files += row.files;
  slices.set(key, slice);
};

const largestFirst = <TKey extends string>(slices: Map<TKey, FileUsageSlice<TKey>>) =>
  [...slices.values()].sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key));

/**
 * What a storage quota is spent on.
 *
 * Reads exactly the rows the quota counts, so a breakdown always adds up to the
 * figure the user came from: in a workspace that is every member's files, private
 * ones and the recycle bin included; in the personal space it is `countUsage`'s
 * rows, which leave the recycle bin out.
 */
export class FileUsageModel {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;
  private readonly workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
  }

  private counted = () =>
    this.workspaceId
      ? eq(files.workspaceId, this.workspaceId)
      : buildWorkspaceWhere({ userId: this.userId }, files);

  private othersPrivate = () =>
    this.workspaceId
      ? and(eq(files.visibility, 'private'), ne(files.userId, this.userId))
      : undefined;

  /**
   * Rows the viewer must not be able to identify: another member's private
   * file, an upload a share visitor made, and a file in a knowledge base the
   * viewer may not browse.
   */
  private hidden = (restrictedKnowledgeBaseIds: string[]) =>
    or(
      sql`NOT ${notAgentShareFile(files.metadata)}`,
      this.othersPrivate(),
      restrictedKnowledgeBaseIds.length > 0
        ? exists(
            this.db
              .select({ one: sql`1` })
              .from(knowledgeBaseFiles)
              .where(
                and(
                  eq(knowledgeBaseFiles.fileId, files.id),
                  inArray(knowledgeBaseFiles.knowledgeBaseId, restrictedKnowledgeBaseIds),
                ),
              ),
          )
        : undefined,
    )!;

  summarize = async (): Promise<FileUsageSummary> => {
    // Named in a subquery so GROUP BY repeats the alias, not a CASE whose bind
    // parameters Postgres would treat as a different expression.
    const rows = this.db
      .select({
        category: categoryCase().as('category'),
        origin: originCase().as('origin'),
        size: files.size,
        userId: files.userId,
      })
      .from(files)
      .where(this.counted())
      .as('usage_rows');

    const groups = await this.db
      .select({
        bytes: sum(rows.size).mapWith(Number),
        category: rows.category,
        files: count(),
        origin: rows.origin,
        userId: rows.userId,
      })
      .from(rows)
      .groupBy(rows.category, rows.origin, rows.userId);

    const byCategory = new Map<FileUsageCategory, FileUsageSlice<FileUsageCategory>>();
    const byOrigin = new Map<FileUsageOrigin, FileUsageSlice<FileUsageOrigin>>();
    const byUploader = new Map<string, FileUsageSlice>();
    const total = { bytes: 0, files: 0 };

    for (const group of groups) {
      total.bytes += group.bytes;
      total.files += group.files;
      addTo(byCategory, group.category, group);
      addTo(byOrigin, group.origin, group);
      addTo(byUploader, group.userId, group);
    }

    return {
      ...total,
      byCategory: largestFirst(byCategory),
      byOrigin: largestFirst(byOrigin),
      byUploader: largestFirst(byUploader),
    };
  };

  /** The counted files, largest first. */
  listLargest = async (
    { limit, offset, ...filters }: FileUsageListParams,
    { restrictedKnowledgeBaseIds = [] }: { restrictedKnowledgeBaseIds?: string[] } = {},
  ): Promise<{ items: FileUsageItem[]; total: number }> => {
    const where = and(this.counted(), matching(filters));

    const [items, [row]] = await Promise.all([
      this.db
        .select({
          category: categoryCase(),
          createdAt: files.createdAt,
          fileType: files.fileType,
          hidden: sql<boolean>`${this.hidden(restrictedKnowledgeBaseIds)}`,
          id: files.id,
          inTrash: sql<boolean>`${files.isDeleted} IS TRUE`,
          inLibrary: sql<boolean>`COALESCE(${or(
            libraryVisibleFile(files.source, files.metadata),
            ownChatAttachment(files.source, files.userId, this.userId),
          )}, false)`,
          key: fileKey(),
          name: files.name,
          origin: originCase(),
          size: files.size,
          userId: files.userId,
        })
        .from(files)
        .where(where)
        .orderBy(desc(files.size), desc(files.createdAt), files.id)
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(files).where(where),
    ]);

    return {
      items: items.map(({ hidden, id, inLibrary, name, ...item }) => ({
        ...item,
        id: hidden ? null : id,
        name: hidden ? null : name,
        openable: !hidden && inLibrary && !item.inTrash,
      })),
      total: row?.total ?? 0,
    };
  };

  private targeted = (target: FileUsageCleanupTarget) =>
    'keys' in target
      ? and(this.counted(), inArray(fileKey(), target.keys))
      : and(this.counted(), matching(target.filters), lte(files.createdAt, target.createdBefore));

  /** What deleting the target frees, and how much of it the viewer may not see. */
  previewCleanup = async (
    target: FileUsageCleanupTarget,
    { restrictedKnowledgeBaseIds = [] }: { restrictedKnowledgeBaseIds?: string[] } = {},
  ): Promise<FileUsageCleanupPreview> => {
    const [row] = await this.db
      .select({
        bytes: sql`COALESCE(${sum(files.size)}, 0)`.mapWith(Number),
        files: count(),
        hiddenFiles:
          sql`count(*) FILTER (WHERE ${this.hidden(restrictedKnowledgeBaseIds)})`.mapWith(Number),
        privateFiles: sql`count(*) FILTER (WHERE ${this.othersPrivate() ?? sql`false`})`.mapWith(
          Number,
        ),
      })
      .from(files)
      .where(this.targeted(target));

    return row;
  };

  /** Ids of the files to delete next, largest first. Never send these to the viewer. */
  findCleanupIds = async (target: FileUsageCleanupTarget, limit: number): Promise<string[]> => {
    const rows = await this.db
      .select({ id: files.id })
      .from(files)
      .where(this.targeted(target))
      .orderBy(desc(files.size), files.id)
      .limit(limit);

    return rows.map(({ id }) => id);
  };
}
