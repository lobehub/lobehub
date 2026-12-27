import type {
  UserMemoryActivity,
  UserMemoryContext,
  UserMemoryDetail,
  UserMemoryIdentity,
  UserMemoryPreference,
} from '@lobechat/types';
import { LayersEnum } from '@lobechat/types';
import type { AnyColumn, SQL } from 'drizzle-orm';
import { and, asc, desc, eq, sql } from 'drizzle-orm';

import {
  userMemories,
  userMemoriesContexts,
  userMemoriesIdentities,
  userMemoriesPreferences,
} from '../../../schemas';
import { selectNonVectorColumns } from '../../../utils/columns';
import { contextMemoryIds } from '../legacyParents';
import type { UserMemoryModelContext } from './context';

export type ListMemoriesItem<L extends LayersEnum> = L extends LayersEnum.Context
  ? UserMemoryDetail & {
      context: UserMemoryContext;
      layer: LayersEnum.Context;
    }
  : L extends LayersEnum.Identity
    ? UserMemoryDetail & {
        identity: UserMemoryIdentity;
        layer: LayersEnum.Identity;
      }
    : L extends LayersEnum.Preference
      ? UserMemoryDetail & {
          layer: LayersEnum.Preference;
          preference: UserMemoryPreference;
        }
      : L extends LayersEnum.Activity
        ? UserMemoryDetail & {
            activity: UserMemoryActivity;
            layer: LayersEnum.Activity;
          }
        : never;

export interface ListMemoriesParams<L extends LayersEnum> {
  layer?: L;
  order?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

/**
 * NOTICE: internal service / backend / data aggregation use only, for most of the UI related use-cases,
 * please use `queryMemories` method instead.
 */
export const listMemories = async <
  L extends LayersEnum,
  R extends UserMemoryDetail = ListMemoriesItem<L>,
>(
  ctx: UserMemoryModelContext,
  params: ListMemoriesParams<L>,
): Promise<R[]> => {
  const { layer = LayersEnum.Context, order = 'desc', page = 1, pageSize = 20 } = params;

  const normalizedPage = Math.max(1, page ?? 1);
  const normalizedPageSize = Math.min(Math.max(pageSize ?? 20, 1), 100);
  const offset = (normalizedPage - 1) * normalizedPageSize;
  const applyOrder = order === 'asc' ? asc : desc;

  const baseSelection = selectNonVectorColumns(userMemories);
  const contextSelection = selectNonVectorColumns(userMemoriesContexts);
  const identitySelection = selectNonVectorColumns(userMemoriesIdentities);
  const preferenceSelection = selectNonVectorColumns(userMemoriesPreferences);
  // TODO(@nekomeowww): extract a shared selection for the activity branch.

  const baseWhere = and(ctx.memoryWhere(userMemories), eq(userMemories.memoryLayer, layer));

  const buildOrderBy = (updatedAtColumn: AnyColumn | SQL, createdAtColumn: AnyColumn | SQL) =>
    [applyOrder(updatedAtColumn), applyOrder(createdAtColumn)].filter(
      (item): item is SQL => item !== undefined,
    );

  switch (layer) {
    case LayersEnum.Context: {
      const orderByClauses = buildOrderBy(
        userMemoriesContexts.updatedAt,
        userMemoriesContexts.createdAt,
      );
      const memoryIds = contextMemoryIds(ctx.db);
      const joinCondition = and(
        eq(userMemories.userId, userMemoriesContexts.userId),
        eq(userMemories.id, memoryIds.memoryId),
      );

      const rows = await ctx.db
        .select({
          context: contextSelection,
          memory: baseSelection,
        })
        .from(userMemoriesContexts)
        .innerJoinLateral(memoryIds, sql`true`)
        .innerJoin(userMemories, joinCondition)
        .where(baseWhere)
        .orderBy(...orderByClauses)
        .limit(normalizedPageSize)
        .offset(offset);

      return rows.map((row) => ({
        context: row.context,
        layer: LayersEnum.Context,
        memory: row.memory,
      })) as unknown as R[];
    }
    case LayersEnum.Identity: {
      const orderByClauses = buildOrderBy(
        userMemoriesIdentities.updatedAt,
        userMemoriesIdentities.createdAt,
      );
      const joinCondition = and(
        eq(userMemories.id, userMemoriesIdentities.userMemoryId),
        ctx.memoryWhere(userMemoriesIdentities),
      );

      const rows = await ctx.db
        .select({
          identity: identitySelection,
          memory: baseSelection,
        })
        .from(userMemories)
        .innerJoin(userMemoriesIdentities, joinCondition)
        .where(baseWhere)
        .orderBy(...orderByClauses)
        .limit(normalizedPageSize)
        .offset(offset);

      return rows.map((row) => ({
        identity: row.identity,
        layer: LayersEnum.Identity,
        memory: row.memory,
      })) as unknown as R[];
    }
    case LayersEnum.Preference: {
      const orderByClauses = buildOrderBy(
        userMemoriesPreferences.updatedAt,
        userMemoriesPreferences.createdAt,
      );
      const joinCondition = and(
        eq(userMemories.id, userMemoriesPreferences.userMemoryId),
        ctx.memoryWhere(userMemoriesPreferences),
      );

      const rows = await ctx.db
        .select({
          memory: baseSelection,
          preference: preferenceSelection,
        })
        .from(userMemories)
        .innerJoin(userMemoriesPreferences, joinCondition)
        .where(baseWhere)
        .orderBy(...orderByClauses)
        .limit(normalizedPageSize)
        .offset(offset);

      return rows.map((row) => ({
        layer: LayersEnum.Preference,
        memory: row.memory,
        preference: row.preference,
      })) as unknown as R[];
    }
  }

  return [];
};
