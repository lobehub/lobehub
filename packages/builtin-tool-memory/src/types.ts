import type {
  ActivityMemoryItemSchema,
  AddIdentityActionSchema,
  ContextMemoryItemSchema,
  PreferenceMemoryItemSchema,
  RemoveIdentityActionSchema,
  RemoveMemoryActionSchema,
  UpdateActivityToolInputSchema,
  UpdateContextToolInputSchema,
  UpdateIdentityToolInputSchema,
  UpdatePreferenceToolInputSchema,
} from '@lobechat/memory-user-memory/schemas';
import type {
  ListMemoriesParams,
  ListMemoriesResult,
  QueryTaxonomyOptionsResult,
  SearchMemoryResult,
} from '@lobechat/types';
import type { z } from 'zod';

export const MemoryApiName = {
  addActivityMemory: 'addActivityMemory',
  addContextMemory: 'addContextMemory',
  addIdentityMemory: 'addIdentityMemory',
  addPreferenceMemory: 'addPreferenceMemory',
  listUserMemories: 'listUserMemories',
  queryTaxonomyOptions: 'queryTaxonomyOptions',
  removeActivityMemory: 'removeActivityMemory',
  removeContextMemory: 'removeContextMemory',
  removeIdentityMemory: 'removeIdentityMemory',
  removePreferenceMemory: 'removePreferenceMemory',
  searchUserMemory: 'searchUserMemory',
  updateActivityMemory: 'updateActivityMemory',
  updateContextMemory: 'updateContextMemory',
  updateIdentityMemory: 'updateIdentityMemory',
  updatePreferenceMemory: 'updatePreferenceMemory',
} as const;

export type MemoryApiNameType = (typeof MemoryApiName)[keyof typeof MemoryApiName];

/** APIs available to an Agent Share visitor when the creator grants read access. */
export const MEMORY_READ_API_NAMES: ReadonlySet<MemoryApiNameType> = new Set([
  MemoryApiName.listUserMemories,
  MemoryApiName.queryTaxonomyOptions,
  MemoryApiName.searchUserMemory,
]);

/**
 * APIs that mutate the user's memory store. Single source of truth shared by
 * the Agent Share server gate (which strips them from visitor runs
 * unconditionally) and the share settings picker (which pre-disables them),
 * so adding a write API here keeps both sides in step.
 */
export const MEMORY_WRITE_API_NAMES: ReadonlySet<MemoryApiNameType> = new Set([
  MemoryApiName.addActivityMemory,
  MemoryApiName.addContextMemory,
  MemoryApiName.addIdentityMemory,
  MemoryApiName.addPreferenceMemory,
  MemoryApiName.removeActivityMemory,
  MemoryApiName.removeContextMemory,
  MemoryApiName.removeIdentityMemory,
  MemoryApiName.removePreferenceMemory,
  MemoryApiName.updateActivityMemory,
  MemoryApiName.updateContextMemory,
  MemoryApiName.updateIdentityMemory,
  MemoryApiName.updatePreferenceMemory,
]);

/** @deprecated Use MemoryApiName instead */
export const UserMemoryApiName = MemoryApiName;

// ==================== Inspector Types ====================

// Search

// SearchUserMemoryState is the same as SearchMemoryResult (executor returns result directly as state)
export type SearchUserMemoryState = SearchMemoryResult & {
  /**
   * Total across the five buckets, pinned by the read-path projector before it
   * drops them. The collapsed chip shows only this number; the card itself
   * hydrates the real buckets when the row is expanded.
   */
  resultCount?: number;
};

export type ListUserMemoriesParams = ListMemoriesParams;
export type ListUserMemoriesState = ListMemoriesResult & {
  /** Pinned item count on projected read-path payloads where `items` is dropped until expansion. */
  resultCount?: number;
};
export type QueryTaxonomyOptionsState = QueryTaxonomyOptionsResult;

// Add Context
export type AddContextMemoryParams = z.infer<typeof ContextMemoryItemSchema>;
export interface AddContextMemoryState {
  contextId?: string;
  memoryId?: string;
}

// Add Activity
export type AddActivityMemoryParams = z.infer<typeof ActivityMemoryItemSchema>;
export interface AddActivityMemoryState {
  activityId?: string;
  memoryId?: string;
}

// Add Identity
export type AddIdentityMemoryParams = z.infer<typeof AddIdentityActionSchema>;
export interface AddIdentityMemoryState {
  identityId?: string;
  memoryId?: string;
}

// Add Preference
export type AddPreferenceMemoryParams = z.infer<typeof PreferenceMemoryItemSchema>;
export interface AddPreferenceMemoryState {
  memoryId?: string;
  preferenceId?: string;
}

// Update Identity
/** Raw tool arguments: the model may send null for fields it leaves unchanged. */
export type UpdateIdentityMemoryParams = z.input<typeof UpdateIdentityToolInputSchema>;
export interface UpdateIdentityMemoryState {
  identityId?: string;
}

// Remove Identity
export type RemoveIdentityMemoryParams = z.infer<typeof RemoveIdentityActionSchema>;
export interface RemoveIdentityMemoryState {
  identityId?: string;
  reason?: string;
}

// Update / Remove Context, Preference, Activity
/** Raw tool arguments: the model may send null for fields it leaves unchanged. */
export type UpdateContextMemoryParams = z.input<typeof UpdateContextToolInputSchema>;
export interface UpdateContextMemoryState {
  contextId?: string;
}
export type RemoveContextMemoryParams = z.infer<typeof RemoveMemoryActionSchema>;
export interface RemoveContextMemoryState {
  contextId?: string;
  reason?: string;
}

export type UpdatePreferenceMemoryParams = z.input<typeof UpdatePreferenceToolInputSchema>;
export interface UpdatePreferenceMemoryState {
  preferenceId?: string;
}
export type RemovePreferenceMemoryParams = z.infer<typeof RemoveMemoryActionSchema>;
export interface RemovePreferenceMemoryState {
  preferenceId?: string;
  reason?: string;
}

export type UpdateActivityMemoryParams = z.input<typeof UpdateActivityToolInputSchema>;
export interface UpdateActivityMemoryState {
  activityId?: string;
}
export type RemoveActivityMemoryParams = z.infer<typeof RemoveMemoryActionSchema>;
export interface RemoveActivityMemoryState {
  activityId?: string;
  reason?: string;
}

export {
  type ListMemoriesParams,
  type ListMemoriesResult,
  type ListMemoryItem,
  type ListMemoryLayer,
  type QueryTaxonomyOptionsParams,
  type QueryTaxonomyOptionsResult,
  type SearchMemoryParams,
  type SearchMemoryResult,
} from '@lobechat/types';
