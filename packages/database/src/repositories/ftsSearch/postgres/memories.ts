import { LayersEnum } from '@lobechat/types';
import { and, eq, ne, sql } from 'drizzle-orm';

import { userMemories } from '../../../schemas';
import { visibleMemoryState } from '../../../utils/memoryVisibility';
import { notTrashed } from '../../../utils/softDelete';
import type { FtsSearchBackendResponse, FtsSearchMemoryResult } from '../types';
import type { PostgresFtsSearchContext } from './context';
import { createScoredScan } from './context';
import type { PostgresFtsSearchField } from './dialect';
import { buildResponse, truncate } from './results';

const MEMORY_FIELDS: PostgresFtsSearchField[] = [
  { column: userMemories.title, weight: 4 },
  { column: userMemories.summary, weight: 2 },
  { column: userMemories.details },
];

/** Search user memories by title, summary, and details. */
export async function searchMemories(
  context: PostgresFtsSearchContext,
  query: string,
  limit: number,
): Promise<FtsSearchBackendResponse<FtsSearchMemoryResult>> {
  const { db, dialect } = context;
  const preparedQuery = dialect.prepare(query);
  const userScope = eq(userMemories.userId, context.userId);
  // Preserve text-only scores for workspace requests while narrowing the index scan to the owner.
  const indexedScope = context.scope.workspaceId
    ? dialect.filterWithoutScore?.(userMemories.id, userMemories.userId, context.userId)
    : userScope;
  const { source, score, match } = createScoredScan(
    context,
    userMemories,
    MEMORY_FIELDS,
    preparedQuery,
    indexedScope,
  );

  const rows = await db
    .select({
      createdAt: userMemories.createdAt,
      id: userMemories.id,
      memoryLayer: userMemories.memoryLayer,
      score,
      summary: userMemories.summary,
      title: userMemories.title,
      updatedAt: userMemories.updatedAt,
    })
    .from(source)
    .where(
      and(
        userScope,
        // Experience memory is retired and has no page to land on; keep it out of unified search.
        ne(userMemories.memoryLayer, LayersEnum.Experience),
        notTrashed(userMemories.isDeleted),
        visibleMemoryState(userMemories.state),
        match,
      ),
    )
    .orderBy(sql`${score} DESC`)
    .limit(limit);

  return buildResponse(rows, (row) => ({
    createdAt: row.createdAt,
    description: truncate(row.summary),
    id: row.id,
    memoryLayer: row.memoryLayer,
    relevance: row.relevance,
    title: row.title || 'Untitled Memory',
    type: 'memory' as const,
    updatedAt: row.updatedAt,
  }));
}
