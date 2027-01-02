import type {
  ListMemoriesResult,
  ListMemoryItem,
  ListMemoryLayer,
  UserMemoryItemSimple,
} from '@lobechat/types';
import { LayersEnum } from '@lobechat/types';

export interface QueryMemoriesPageLike {
  items: UserMemoryItemSimple[];
  page: number;
  pageSize: number;
  total: number;
}

const pickTags = (primary?: string[] | null, fallback?: string[] | null): string[] | null => {
  if (Array.isArray(primary) && primary.length > 0) return primary;
  if (Array.isArray(fallback) && fallback.length > 0) return fallback;
  return null;
};

const pickCapturedAt = (
  layerRow: { capturedAt?: Date | string | null; createdAt?: Date | string | null },
  memory: { createdAt?: Date | string | null },
) => layerRow.capturedAt ?? layerRow.createdAt ?? memory.createdAt ?? null;

export const mapQueryMemoriesToListResult = (
  layer: ListMemoryLayer,
  result: QueryMemoriesPageLike,
): ListMemoriesResult => {
  const items: ListMemoryItem[] = result.items.map((entry) => {
    switch (entry.layer) {
      case LayersEnum.Context: {
        return {
          capturedAt: pickCapturedAt(entry.context, entry.memory),
          content: entry.context.description,
          id: entry.context.id,
          memoryCategory: entry.memory.memoryCategory,
          memoryType: entry.memory.memoryType,
          scoreImpact: entry.context.scoreImpact,
          scoreUrgency: entry.context.scoreUrgency,
          status: entry.context.currentStatus,
          tags: pickTags(entry.context.tags, entry.memory.tags),
          title: entry.context.title || entry.memory.title,
          type: entry.context.type,
        };
      }
      case LayersEnum.Activity: {
        return {
          capturedAt: pickCapturedAt(entry.activity, entry.memory),
          content: entry.activity.narrative,
          endsAt: entry.activity.endsAt,
          feedback: entry.activity.feedback,
          id: entry.activity.id,
          memoryCategory: entry.memory.memoryCategory,
          memoryType: entry.memory.memoryType,
          startsAt: entry.activity.startsAt,
          status: entry.activity.status,
          tags: pickTags(entry.activity.tags, entry.memory.tags),
          timezone: entry.activity.timezone,
          title: entry.memory.title,
          type: entry.activity.type,
        };
      }
      case LayersEnum.Identity: {
        return {
          capturedAt: pickCapturedAt(entry.identity, entry.memory),
          content: entry.identity.description,
          id: entry.identity.id,
          memoryCategory: entry.memory.memoryCategory,
          memoryType: entry.memory.memoryType,
          relationship: entry.identity.relationship,
          role: entry.identity.role,
          tags: pickTags(entry.identity.tags, entry.memory.tags),
          title: entry.memory.title,
          type: entry.identity.type,
        };
      }
      case LayersEnum.Preference: {
        return {
          capturedAt: pickCapturedAt(entry.preference, entry.memory),
          content: entry.preference.conclusionDirectives,
          id: entry.preference.id,
          memoryCategory: entry.memory.memoryCategory,
          memoryType: entry.memory.memoryType,
          scorePriority: entry.preference.scorePriority,
          tags: pickTags(entry.preference.tags, entry.memory.tags),
          title: entry.memory.title,
          type: entry.preference.type,
        };
      }
    }
  });

  return {
    hasMore: result.page * result.pageSize < result.total,
    items,
    layer,
    page: result.page,
    pageSize: result.pageSize,
    total: result.total,
  };
};
