import type {
  UserMemoryActivityInsert,
  UserMemoryContextInsert,
  UserMemoryInsert,
  UserMemoryPreferenceInsert,
} from '@lobechat/types';
import type { AnyColumn } from 'drizzle-orm';
import { and, eq } from 'drizzle-orm';

import {
  userMemories,
  userMemoriesActivities,
  userMemoriesContexts,
  userMemoriesPreferences,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import type { UserMemoryModelContext } from './context';
import type {
  IdentityEntryBasePayload,
  UpdateActivityEntryParams,
  UpdateContextEntryParams,
  UpdatePreferenceEntryParams,
} from './types';
import { coerceDate, isPlainRecord, mergeMetadataKeysSql } from './utils';

type Transaction = Parameters<Parameters<LobeChatDatabase['transaction']>[0]>[0];

/** Keep only the keys the caller supplied, so omitted fields keep their stored values. */
const pickDefined = <T extends object>(value: T | undefined): Partial<T> =>
  Object.fromEntries(
    Object.entries(value ?? {}).filter(([, field]) => field !== undefined),
  ) as Partial<T>;

/** Merge supplied metadata keys over the stored object instead of replacing it. */
const withMergedMetadata = <T extends { metadata?: unknown }>(update: T, column: AnyColumn) =>
  isPlainRecord(update.metadata)
    ? { ...update, metadata: mergeMetadataKeysSql(column, update.metadata) }
    : update;

const updateBaseMemory = async (
  tx: Transaction,
  ctx: UserMemoryModelContext,
  userMemoryId: string | null | undefined,
  base: IdentityEntryBasePayload | undefined,
) => {
  if (!userMemoryId) return;

  const baseUpdate: Partial<UserMemoryInsert> = pickDefined(base) as Partial<UserMemoryInsert>;
  if (Object.keys(baseUpdate).length === 0) return;

  if (baseUpdate.lastAccessedAt !== undefined) {
    baseUpdate.lastAccessedAt = coerceDate(baseUpdate.lastAccessedAt) ?? new Date();
  }
  baseUpdate.updatedAt = new Date();

  await tx
    .update(userMemories)
    .set(withMergedMetadata(baseUpdate, userMemories.metadata))
    .where(and(eq(userMemories.id, userMemoryId), ctx.memoryWhere(userMemories)));
};

/**
 * Partially update a context memory owned by the current user. Returns false when the context
 * does not exist or belongs to someone else.
 */
export const updateContextEntry = async (
  ctx: UserMemoryModelContext,
  params: UpdateContextEntryParams,
): Promise<boolean> => {
  return ctx.db.transaction(async (tx) => {
    const context = await tx.query.userMemoriesContexts.findFirst({
      where: and(
        eq(userMemoriesContexts.id, params.contextId),
        ctx.memoryWhere(userMemoriesContexts),
      ),
    });
    if (!context) return false;

    // Legacy contexts list their memories in `userMemoryIds`; only a single listed memory is
    // unambiguously this context's own base row.
    const legacyIds = Array.isArray(context.userMemoryIds) ? context.userMemoryIds : [];
    const baseId = context.userMemoryId ?? (legacyIds.length === 1 ? legacyIds[0] : undefined);
    await updateBaseMemory(tx, ctx, baseId, params.base);

    const contextUpdate = pickDefined(params.context) as Partial<UserMemoryContextInsert>;
    if (Object.keys(contextUpdate).length > 0) {
      contextUpdate.updatedAt = new Date();
      await tx
        .update(userMemoriesContexts)
        .set(withMergedMetadata(contextUpdate, userMemoriesContexts.metadata))
        .where(
          and(eq(userMemoriesContexts.id, params.contextId), ctx.memoryWhere(userMemoriesContexts)),
        );
    }

    return true;
  });
};

/** Partially update a preference memory owned by the current user. */
export const updatePreferenceEntry = async (
  ctx: UserMemoryModelContext,
  params: UpdatePreferenceEntryParams,
): Promise<boolean> => {
  return ctx.db.transaction(async (tx) => {
    const preference = await tx.query.userMemoriesPreferences.findFirst({
      where: and(
        eq(userMemoriesPreferences.id, params.preferenceId),
        ctx.memoryWhere(userMemoriesPreferences),
      ),
    });
    if (!preference) return false;

    await updateBaseMemory(tx, ctx, preference.userMemoryId, params.base);

    const preferenceUpdate = pickDefined(params.preference) as Partial<UserMemoryPreferenceInsert>;
    if (Object.keys(preferenceUpdate).length > 0) {
      preferenceUpdate.updatedAt = new Date();
      await tx
        .update(userMemoriesPreferences)
        .set(withMergedMetadata(preferenceUpdate, userMemoriesPreferences.metadata))
        .where(
          and(
            eq(userMemoriesPreferences.id, params.preferenceId),
            ctx.memoryWhere(userMemoriesPreferences),
          ),
        );
    }

    return true;
  });
};

/** Partially update an activity memory owned by the current user. */
export const updateActivityEntry = async (
  ctx: UserMemoryModelContext,
  params: UpdateActivityEntryParams,
): Promise<boolean> => {
  return ctx.db.transaction(async (tx) => {
    const activity = await tx.query.userMemoriesActivities.findFirst({
      where: and(
        eq(userMemoriesActivities.id, params.activityId),
        ctx.memoryWhere(userMemoriesActivities),
      ),
    });
    if (!activity) return false;

    await updateBaseMemory(tx, ctx, activity.userMemoryId, params.base);

    const { endsAt, startsAt, ...rest } = params.activity ?? {};
    const activityUpdate = pickDefined(rest) as Partial<UserMemoryActivityInsert>;
    if (endsAt !== undefined) activityUpdate.endsAt = coerceDate(endsAt);
    if (startsAt !== undefined) activityUpdate.startsAt = coerceDate(startsAt);

    if (Object.keys(activityUpdate).length > 0) {
      activityUpdate.updatedAt = new Date();
      await tx
        .update(userMemoriesActivities)
        .set(withMergedMetadata(activityUpdate, userMemoriesActivities.metadata))
        .where(
          and(
            eq(userMemoriesActivities.id, params.activityId),
            ctx.memoryWhere(userMemoriesActivities),
          ),
        );
    }

    return true;
  });
};
