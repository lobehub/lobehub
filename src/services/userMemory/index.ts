import { mapQueryMemoriesToListResult } from '@lobechat/builtin-tool-memory/executionRuntime';
import {
  type ActivityMemoryItemSchema,
  type AddIdentityActionSchema,
  type ContextMemoryItemSchema,
  type PreferenceMemoryItemSchema,
  type RemoveIdentityActionSchema,
  type RemoveMemoryAction,
  type UpdateActivityToolParsed,
  type UpdateContextToolParsed,
  type UpdateIdentityToolInputSchema,
  type UpdatePreferenceToolParsed,
} from '@lobechat/memory-user-memory/schemas';
import {
  type ActivityListParams,
  type ActivityListResult,
  type AddActivityMemoryResult,
  type AddContextMemoryResult,
  type AddIdentityMemoryResult,
  type AddPreferenceMemoryResult,
  type IdentityListParams,
  type IdentityListResult,
  type LayersEnum,
  type ListMemoriesParams,
  type ListMemoriesResult,
  type QueryTaxonomyOptionsParams,
  type QueryTaxonomyOptionsResult,
  type RemoveActivityMemoryResult,
  type RemoveContextMemoryResult,
  type RemoveIdentityMemoryResult,
  type RemovePreferenceMemoryResult,
  type SearchMemoryParams,
  type SearchMemoryResult,
  type TypesEnum,
  type UpdateActivityMemoryResult,
  type UpdateContextMemoryResult,
  type UpdateIdentityMemoryResult,
  type UpdatePreferenceMemoryResult,
} from '@lobechat/types';
import { type z } from 'zod';

import { lambdaClient } from '@/libs/trpc/client';

class UserMemoryService {
  addActivityMemory = async (
    params: z.infer<typeof ActivityMemoryItemSchema>,
  ): Promise<AddActivityMemoryResult> => {
    return lambdaClient.userMemories.toolAddActivityMemory.mutate(params);
  };

  addContextMemory = async (
    params: z.infer<typeof ContextMemoryItemSchema>,
  ): Promise<AddContextMemoryResult> => {
    return lambdaClient.userMemories.toolAddContextMemory.mutate(params);
  };

  addIdentityMemory = async (
    params: z.infer<typeof AddIdentityActionSchema>,
  ): Promise<AddIdentityMemoryResult> => {
    return lambdaClient.userMemories.toolAddIdentityMemory.mutate(params);
  };

  addPreferenceMemory = async (
    params: z.infer<typeof PreferenceMemoryItemSchema>,
  ): Promise<AddPreferenceMemoryResult> => {
    return lambdaClient.userMemories.toolAddPreferenceMemory.mutate(params);
  };

  removeIdentityMemory = async (
    params: z.infer<typeof RemoveIdentityActionSchema>,
  ): Promise<RemoveIdentityMemoryResult> => {
    return lambdaClient.userMemories.toolRemoveIdentityMemory.mutate(params);
  };

  getMemoryDetail = async (params: { id: string; layer: LayersEnum }) => {
    return lambdaClient.userMemories.getMemoryDetail.query(params);
  };

  getPersona = async () => {
    return lambdaClient.userMemory.getPersona.query();
  };

  /**
   * Query activities with pagination, search, and sorting
   * Returns flat structure optimized for frontend display
   */
  queryActivities = async (params?: ActivityListParams): Promise<ActivityListResult> => {
    return lambdaClient.userMemories.queryActivities.query(params);
  };

  /**
   * Query identities with pagination, search, and sorting
   * Returns flat structure optimized for frontend display
   */
  queryIdentities = async (params?: IdentityListParams): Promise<IdentityListResult> => {
    return lambdaClient.userMemories.queryIdentities.query(params);
  };

  retrieveMemory = async (params: SearchMemoryParams): Promise<SearchMemoryResult> => {
    return lambdaClient.userMemories.toolSearchMemory.query(params);
  };

  searchMemory = async (params: SearchMemoryParams): Promise<SearchMemoryResult> => {
    return lambdaClient.userMemories.toolSearchMemory.query(params);
  };

  queryTags = async (params?: { layers?: LayersEnum[]; page?: number; size?: number }) => {
    return lambdaClient.userMemories.queryTags.query(params);
  };

  queryIdentityRoles = async (params?: { page?: number; size?: number }) => {
    return lambdaClient.userMemories.queryIdentityRoles.query(params);
  };

  queryTaxonomyOptions = async (
    params?: QueryTaxonomyOptionsParams,
  ): Promise<QueryTaxonomyOptionsResult> => {
    return lambdaClient.userMemories.queryTaxonomyOptions.query(params);
  };

  /**
   * Query identities for chat context injection
   * Only returns user's own identities (relationship === 'self' or null)
   */
  queryIdentitiesForInjection = async (params?: { limit?: number }) => {
    return lambdaClient.userMemories.queryIdentitiesForInjection.query(params);
  };

  listMemories = async (params: ListMemoriesParams): Promise<ListMemoriesResult> => {
    const result = await this.queryMemories({
      categories: params.categories,
      layer: params.layer,
      order: params.order ?? 'desc',
      page: params.page ?? 1,
      pageSize: Math.min(Math.max(params.pageSize ?? 20, 1), 50),
      q: params.q,
      sort: params.sort,
      status: params.status,
      tags: params.tags,
      types: params.types as TypesEnum[] | undefined,
    });

    return mapQueryMemoriesToListResult(params.layer, result);
  };

  queryMemories = async (params?: {
    categories?: string[];
    layer?: LayersEnum;
    order?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
    q?: string;
    sort?: 'capturedAt' | 'scoreImpact' | 'scorePriority' | 'scoreUrgency' | 'startsAt';
    status?: string[];
    tags?: string[];
    types?: TypesEnum[];
  }) => {
    return lambdaClient.userMemories.queryMemories.query(params);
  };

  updateIdentityMemory = async (
    params: z.output<typeof UpdateIdentityToolInputSchema>,
  ): Promise<UpdateIdentityMemoryResult> => {
    return lambdaClient.userMemories.toolUpdateIdentityMemory.mutate(params);
  };

  updateContextMemory = async (
    params: UpdateContextToolParsed,
  ): Promise<UpdateContextMemoryResult> => {
    return lambdaClient.userMemories.toolUpdateContextMemory.mutate(params);
  };

  removeContextMemory = async (params: RemoveMemoryAction): Promise<RemoveContextMemoryResult> => {
    return lambdaClient.userMemories.toolRemoveContextMemory.mutate(params);
  };

  updatePreferenceMemory = async (
    params: UpdatePreferenceToolParsed,
  ): Promise<UpdatePreferenceMemoryResult> => {
    return lambdaClient.userMemories.toolUpdatePreferenceMemory.mutate(params);
  };

  removePreferenceMemory = async (
    params: RemoveMemoryAction,
  ): Promise<RemovePreferenceMemoryResult> => {
    return lambdaClient.userMemories.toolRemovePreferenceMemory.mutate(params);
  };

  updateActivityMemory = async (
    params: UpdateActivityToolParsed,
  ): Promise<UpdateActivityMemoryResult> => {
    return lambdaClient.userMemories.toolUpdateActivityMemory.mutate(params);
  };

  removeActivityMemory = async (
    params: RemoveMemoryAction,
  ): Promise<RemoveActivityMemoryResult> => {
    return lambdaClient.userMemories.toolRemoveActivityMemory.mutate(params);
  };
}

export const userMemoryService = new UserMemoryService();
export { memoryCRUDService } from './crud';
export { memoryExtractionService } from './extraction';
