import {
  WORK_PROVIDER_RESOURCE_TYPES,
  type WorkListBaseItem,
  type WorkListItem,
  type WorkSkillProvider,
  type WorkSummaryItem,
  type WorkSummaryMap,
  type WorkType,
  type WorkVersionEventItem,
  type WorkVersionEventMap,
  type WorkVersionItem,
  type WorkVisibility,
} from '@lobechat/types';
import type { SQL } from 'drizzle-orm';
import { and, desc, eq, inArray, isNull, lt, or } from 'drizzle-orm';

import { documents } from '../../schemas/file';
import { tasks } from '../../schemas/task';
import { topics } from '../../schemas/topic';
import { works, workVersions } from '../../schemas/work';
import { nonNull } from '../utils/rows';
import { type WorkContext, workOwnership } from './context';
import { getTotalCostByWorkIds } from './cost';
import {
  currentTaskSummaryFields,
  currentVersionEventSelection,
  currentVersions,
  currentWorkListFields,
  documentSummaryJoin,
  resourceDeletedField,
  resourceLiveFilter,
  taskSummaryJoin,
} from './internal';
import {
  resolveAllowedWorkTypes,
  resolveWorkTypeAdapters,
  WORK_TYPE_ADAPTERS,
  workTypeAdapters,
} from './registry';

/**
 * Conversation queries still fan out once per registered Work type, then
 * merge and dedupe the event rows in memory.
 */
const WORK_TYPE_COUNT = workTypeAdapters.length;
/**
 * Hard ceiling for batched root-operation queries. `rootOperationIds` length
 * is caller-controlled (the tRPC schema caps only `limit`), so without a clamp
 * a long conversation could inflate the ORDER-BY query and in-memory
 * repartitioning far beyond the final capped result.
 */
const MAX_SUMMARY_ROW_LIMIT = 1000;

export const listByRootOperation = async (
  ctx: WorkContext,
  params: {
    /** Opt-in gates for newer work types; see {@link resolveAllowedWorkTypes}. */
    includeArtboardWorks?: boolean;
    includeFileWorks?: boolean;
    includeLiveReportWorks?: boolean;
    limit?: number;
    rootOperationId?: string | null;
  },
): Promise<WorkVersionEventItem[]> => {
  if (!params.rootOperationId) return [];

  const map = await listByRootOperations(ctx, {
    includeArtboardWorks: params.includeArtboardWorks,
    includeFileWorks: params.includeFileWorks,
    includeLiveReportWorks: params.includeLiveReportWorks,
    limit: params.limit,
    rootOperationIds: [params.rootOperationId],
  });

  return nonNull(
    map[params.rootOperationId],
    'the work summary bucket of a requested root operation',
  );
};

export const existsByRootOperation = async (
  ctx: WorkContext,
  params: {
    /** Opt-in gates for newer work types; see {@link resolveAllowedWorkTypes}. */
    includeArtboardWorks?: boolean;
    includeFileWorks?: boolean;
    rootOperationId?: string | null;
  },
): Promise<boolean> => {
  if (!params.rootOperationId) return false;
  const allowedTypes = resolveAllowedWorkTypes(params);
  if (allowedTypes.length === 0) return false;

  const [row] = await ctx.db
    .select({ id: workVersions.id })
    .from(workVersions)
    .innerJoin(works, and(eq(workVersions.workId, works.id), workOwnership(ctx)))
    .where(
      and(
        eq(workVersions.rootOperationId, params.rootOperationId),
        inArray(works.type, allowedTypes),
      ),
    )
    .limit(1);

  return Boolean(row);
};

export const listByRootOperations = async (
  ctx: WorkContext,
  params: {
    /** Opt-in gates for newer work types; see {@link resolveAllowedWorkTypes}. */
    includeArtboardWorks?: boolean;
    includeFileWorks?: boolean;
    includeLiveReportWorks?: boolean;
    limit?: number;
    rootOperationIds?: string[] | null;
  },
): Promise<WorkVersionEventMap> => {
  const rootOperationIds = Array.from(
    new Set((params.rootOperationIds ?? []).filter((id): id is string => !!id)),
  ).sort();
  if (rootOperationIds.length === 0) return {};

  const limit = params.limit ?? 20;
  const result: WorkVersionEventMap = Object.fromEntries(
    rootOperationIds.map((rootOperationId) => [rootOperationId, []]),
  );
  // One batched query per work type across all ids (instead of one per type
  // per id); rows are re-partitioned per rootOperationId below. Each per-type
  // query over-fetches up to `limit` rows per id, clamped like the sibling
  // listSummariesByRootOperations.
  const filters = [inArray(workVersions.rootOperationId, rootOperationIds)];
  const rowLimit = Math.min(rootOperationIds.length * limit, MAX_SUMMARY_ROW_LIMIT);
  const itemsByType = await Promise.all(
    resolveWorkTypeAdapters(params).map((adapter) =>
      adapter.listVersionEvents(ctx, filters, rowLimit),
    ),
  );

  const items = itemsByType
    .flat()
    .sort((a, b) => b.version.createdAt.getTime() - a.version.createdAt.getTime());

  for (const item of items) {
    // Every adapter filters rows by inArray(rootOperationId, rootOperationIds),
    // and `result` holds a bucket for each of those ids.
    const bucket = nonNull(
      result[nonNull(item.version.rootOperationId, 'work_versions.root_operation_id')],
      'the work summary bucket of a requested root operation',
    );
    if (bucket.length >= limit) continue;
    bucket.push(item);
  }

  return result;
};

/** Summary cards of these Works, newest first; Works the caller cannot see drop out. */
const summariesOf = async (ctx: WorkContext, workIds: string[]): Promise<WorkSummaryItem[]> => {
  const rows = await ctx.db
    .select({
      event: currentVersionEventSelection,
      ...currentTaskSummaryFields,
      resourceDeleted: resourceDeletedField,
      version: {
        createdAt: currentVersions.createdAt,
        id: currentVersions.id,
        version: currentVersions.version,
      },
      work: currentWorkListFields,
    })
    .from(works)
    .innerJoin(currentVersions, eq(works.currentVersionId, currentVersions.id))
    .leftJoin(tasks, taskSummaryJoin(ctx))
    // LEFT JOIN, like the tasks one: an orphaned document Work (backing row
    // hard-deleted outside the tool path) must still surface, so the UI can
    // render it as "document deleted" and offer removal instead of showing a
    // live-looking card that 404s on click.
    .leftJoin(documents, documentSummaryJoin)
    .where(and(workOwnership(ctx), inArray(works.id, workIds)))
    .orderBy(desc(works.updatedAt), desc(works.id));

  const costByWorkId = await getTotalCostByWorkIds(
    ctx,
    rows.map((row) => row.work.id),
  );

  return rows.map((row) =>
    WORK_TYPE_ADAPTERS[row.work.type].mapCurrentRow(row, costByWorkId.get(row.work.id) ?? null),
  );
};

/** Summary cards of the given Works, as the conversation shows them; unknown or hidden ids drop out. */
export const listSummariesByIds = async (
  ctx: WorkContext,
  workIds: string[],
): Promise<WorkSummaryItem[]> => {
  const ids = [...new Set(workIds.filter(Boolean))];
  return ids.length ? summariesOf(ctx, ids) : [];
};

export const listSummariesByRootOperations = async (
  ctx: WorkContext,
  params: {
    /** Opt-in gates for newer work types; see {@link resolveAllowedWorkTypes}. */
    includeArtboardWorks?: boolean;
    includeFileWorks?: boolean;
    includeLiveReportWorks?: boolean;
    limit?: number;
    rootOperationIds?: string[] | null;
    /**
     * Narrows the type set to the ones the caller actually draws, on top of the
     * opt-in gates. A caller that drops a type from the result afterwards (a
     * Channel card keeps `external` + `canvas`) would otherwise have that type
     * take a summary slot: opting into canvases also enables `file` and
     * `collection`, and 20 files saved after the link would push it past `limit`
     * before the caller filters them out.
     */
    types?: WorkType[];
  },
): Promise<WorkSummaryMap> => {
  const rootOperationIds = Array.from(
    new Set((params.rootOperationIds ?? []).filter((id): id is string => !!id)),
  ).sort();
  const result: WorkSummaryMap = Object.fromEntries(
    rootOperationIds.map((rootOperationId) => [rootOperationId, []]),
  );
  if (rootOperationIds.length === 0) return result;

  // Intersect the caller's own types with the opt-in gates: an un-opted-in
  // request cannot widen its read set by naming a gated type.
  const allowedTypes = resolveAllowedWorkTypes(params).filter(
    (type) => !params.types || params.types.includes(type),
  );
  if (allowedTypes.length === 0) return result;

  const limit = params.limit ?? 20;
  const rowLimit = Math.min(rootOperationIds.length * limit, MAX_SUMMARY_ROW_LIMIT);

  // Anchor each Work to the LATEST version event among the requested operations
  // (latest-wins within the caller's anchor set — typically one conversation's
  // operations). An edit made in another conversation's operation is outside
  // this set, so it never steals the card from this conversation's summaries.
  const eventRows = await ctx.db
    .select({
      createdAt: workVersions.createdAt,
      rootOperationId: workVersions.rootOperationId,
      workId: workVersions.workId,
    })
    .from(workVersions)
    .innerJoin(works, and(eq(workVersions.workId, works.id), workOwnership(ctx)))
    // Gate `file` works out of the anchor set for un-opted-in requests, so a
    // gated type can never anchor a summary card (see resolveAllowedWorkTypes).
    .where(
      and(
        inArray(workVersions.rootOperationId, rootOperationIds),
        inArray(works.type, allowedTypes),
      ),
    )
    .orderBy(desc(workVersions.createdAt))
    .limit(rowLimit);

  const anchorByWorkId = new Map<string, string>();
  for (const row of eventRows) {
    // The query filters on inArray(rootOperationId, rootOperationIds).
    const rootOperationId = nonNull(row.rootOperationId, 'work_versions.root_operation_id');
    if (!anchorByWorkId.has(row.workId)) anchorByWorkId.set(row.workId, rootOperationId);
  }
  if (anchorByWorkId.size === 0) return result;

  const summaries = await summariesOf(ctx, Array.from(anchorByWorkId.keys()));

  for (const summary of summaries) {
    // Rows are filtered to anchorByWorkId keys, whose values are requested ids,
    // and `result` holds a bucket for each of those ids.
    const bucket = nonNull(
      result[nonNull(anchorByWorkId.get(summary.id), 'the anchor of a listed work')],
      'the work summary bucket of a requested root operation',
    );
    if (bucket.length >= limit) continue;
    bucket.push(summary);
  }

  return result;
};

export const listByConversation = async (
  ctx: WorkContext,
  params: {
    /** Opt-in gates for newer work types; see {@link resolveAllowedWorkTypes}. */
    includeArtboardWorks?: boolean;
    includeFileWorks?: boolean;
    includeLiveReportWorks?: boolean;
    limit?: number;
    threadId?: string | null;
    topicId?: string | null;
  },
): Promise<WorkListItem[]> => {
  if (!params.topicId) return [];

  const limit = params.limit ?? 50;
  const threadFilter = params.threadId
    ? eq(workVersions.threadId, params.threadId)
    : isNull(workVersions.threadId);

  const rowsByType = await Promise.all(
    resolveWorkTypeAdapters(params).map((adapter) =>
      adapter.listConversationRows(ctx, {
        rowLimit: limit * WORK_TYPE_COUNT,
        threadFilter,
        topicId: params.topicId!,
      }),
    ),
  );

  const rows = rowsByType
    .flat()
    .sort((a, b) => b.eventCreatedAt.getTime() - a.eventCreatedAt.getTime());

  const seen = new Set<string>();
  const items: WorkListItem[] = [];
  for (const row of rows) {
    if (seen.has(row.item.id)) continue;
    seen.add(row.item.id);
    items.push(row.item);
    if (items.length >= limit) break;
  }

  return items;
};

export const listVersions = async (
  ctx: WorkContext,
  workId: string,
): Promise<WorkVersionItem[]> => {
  const rows = await ctx.db
    .select({ version: workVersions })
    .from(workVersions)
    .innerJoin(works, and(eq(workVersions.workId, works.id), workOwnership(ctx)))
    .where(eq(workVersions.workId, workId))
    .orderBy(desc(workVersions.version));

  return rows.map((row) => row.version);
};

/** Default page size for the workspace-wide Work list. */
const WORKSPACE_WORK_LIMIT = 30;

export interface ListByWorkspaceParams {
  cursor?: string | null;
  /** Opt-in gates for newer work types; see {@link resolveAllowedWorkTypes}. */
  includeArtboardWorks?: boolean;
  includeFileWorks?: boolean;
  includeLiveReportWorks?: boolean;
  limit?: number;
  /** Narrow results to Works first produced by one agent. */
  originAgentId?: string | null;
  /** Narrow the `external` type to a single skill provider's resource types. */
  provider?: WorkSkillProvider | null;
  type?: WorkType | null;
  /** Narrow the Resources gallery to Private or Workspace rows. */
  visibility?: WorkVisibility;
}

// Not exported: only used as this module's own return-type annotation. The
// service layer (`src/services/work.ts`) names its own `WorkSummaryPage` for
// client consumption, mirroring how `VerifyReportSummaryPage` is named once,
// at the service boundary, rather than duplicated from the db layer.
interface WorkSummaryPage {
  items: WorkSummaryItem[];
  nextCursor: string | null;
}

/**
 * Keyset cursor over the `(updatedAt, id)` order key. `updatedAt` alone is not
 * unique (batch task creation stamps many rows in the same instant), so the id
 * tie-breaker prevents rows from being skipped or duplicated across pages. The
 * cursor stays opaque to callers: `<updatedAt ISO>|<work id>` (a work id never
 * contains `|`, and neither does an ISO timestamp).
 */
const encodeWorkCursor = (work: Pick<WorkListBaseItem, 'id' | 'updatedAt'>): string =>
  `${work.updatedAt.toISOString()}|${work.id}`;

const decodeWorkCursor = (cursor: string): { id: string; updatedAt: Date } | null => {
  const separator = cursor.indexOf('|');
  if (separator === -1) return null;

  const updatedAt = new Date(cursor.slice(0, separator));
  const id = cursor.slice(separator + 1);
  if (!id || Number.isNaN(updatedAt.getTime())) return null;

  return { id, updatedAt };
};

/**
 * Workspace-wide (cross-topic) Work list for the resource page's 产物 group.
 * Unlike the conversation/root-operation queries, this pages off `works` as the
 * primary table (not `work_versions` events), so `event`/`version` both reflect
 * the Work's current version. `type` optionally narrows to one registry entry;
 * omitting it powers the combined 全部 view. One query serves every type — the
 * per-type differences live in each adapter's `mapCurrentRow`.
 */
export const listByWorkspace = async (
  ctx: WorkContext,
  params: ListByWorkspaceParams,
): Promise<WorkSummaryPage> => {
  const limit = params.limit ?? WORKSPACE_WORK_LIMIT;

  const filters: SQL[] = [
    workOwnership(ctx),
    // Row-level gate: un-opted-in requests never see `file` works, even in the
    // combined (no `type`) view (see resolveAllowedWorkTypes).
    inArray(works.type, resolveAllowedWorkTypes(params)),
    // Orphaned Works (backing resource deleted or trashed) are hidden here
    // rather than shown as dead cards; see resourceLiveFilter.
    resourceLiveFilter,
  ];
  if (params.type) filters.push(eq(works.type, params.type));
  if (params.originAgentId) filters.push(eq(works.originAgentId, params.originAgentId));
  if (ctx.workspaceId && params.visibility) filters.push(eq(works.visibility, params.visibility));
  // User-visible gallery tabs stay per-provider (Linear / GitHub) but filter by
  // provider — its resource types — over the unified `external` Work type.
  if (params.provider) {
    filters.push(eq(works.type, 'external'));
    // inArray needs a mutable array, so spread the readonly tuple.
    filters.push(inArray(works.resourceType, [...WORK_PROVIDER_RESOURCE_TYPES[params.provider]]));
  }

  if (params.cursor) {
    const decoded = decodeWorkCursor(params.cursor);
    // desc(updatedAt), desc(id): the next page holds rows strictly "after" the
    // cursor in that order — older updatedAt, or same updatedAt with a lower id.
    if (decoded)
      filters.push(
        or(
          lt(works.updatedAt, decoded.updatedAt),
          and(eq(works.updatedAt, decoded.updatedAt), lt(works.id, decoded.id)),
        )!,
      );
  }

  const rows = await ctx.db
    .select({
      // Global view has no mutation event to anchor on, so the current version
      // doubles as the surfacing event (mirrors the summary row shape).
      event: currentVersionEventSelection,
      ...currentTaskSummaryFields,
      // Joined for the gallery's group-by-conversation headers; null once the
      // origin topic is deleted (originTopicId is set-null on topic deletion).
      originTopicTitle: topics.title,
      resourceDeleted: resourceDeletedField,
      version: {
        createdAt: currentVersions.createdAt,
        id: currentVersions.id,
        version: currentVersions.version,
      },
      work: currentWorkListFields,
    })
    .from(works)
    .innerJoin(currentVersions, eq(works.currentVersionId, currentVersions.id))
    // LEFT JOINs feed resourceLiveFilter, which drops rows whose backing
    // task / document is gone instead of surfacing them as orphans.
    .leftJoin(tasks, taskSummaryJoin(ctx))
    .leftJoin(documents, documentSummaryJoin)
    .leftJoin(topics, eq(works.originTopicId, topics.id))
    .where(and(...filters))
    .orderBy(desc(works.updatedAt), desc(works.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const costByWorkId = await getTotalCostByWorkIds(
    ctx,
    pageRows.map((row) => row.work.id),
  );

  // Attached after the per-type mapping so adapters stay unaware of the
  // gallery-only topic join.
  const items = pageRows.map((row) => ({
    ...WORK_TYPE_ADAPTERS[row.work.type].mapCurrentRow(row, costByWorkId.get(row.work.id) ?? null),
    originTopicTitle: row.originTopicTitle,
  }));

  return { items, nextCursor: hasMore ? encodeWorkCursor(pageRows.at(-1)!.work) : null };
};
