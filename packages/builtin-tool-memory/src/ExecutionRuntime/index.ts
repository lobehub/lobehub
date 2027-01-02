import {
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
import { formatMemoryListResults, formatMemorySearchResults } from '@lobechat/prompts';
import type {
  AddActivityMemoryResult,
  AddContextMemoryResult,
  AddIdentityMemoryResult,
  AddPreferenceMemoryResult,
  BuiltinServerRuntimeOutput,
  ListMemoriesParams,
  ListMemoriesResult,
  QueryTaxonomyOptionsParams,
  QueryTaxonomyOptionsResult,
  RemoveActivityMemoryResult,
  RemoveContextMemoryResult,
  RemoveIdentityMemoryResult,
  RemovePreferenceMemoryResult,
  SearchMemoryParams,
  SearchMemoryResult,
  UpdateActivityMemoryResult,
  UpdateContextMemoryResult,
  UpdateIdentityMemoryResult,
  UpdatePreferenceMemoryResult,
} from '@lobechat/types';
import { listMemoriesSchema } from '@lobechat/types';
import type { z } from 'zod';

export { mapQueryMemoriesToListResult, type QueryMemoriesPageLike } from './mapListResult';

export interface MemoryRuntimeService {
  addActivityMemory: (
    params: z.infer<typeof ActivityMemoryItemSchema>,
  ) => Promise<AddActivityMemoryResult>;
  addContextMemory: (
    params: z.infer<typeof ContextMemoryItemSchema>,
  ) => Promise<AddContextMemoryResult>;
  addIdentityMemory: (
    params: z.infer<typeof AddIdentityActionSchema>,
  ) => Promise<AddIdentityMemoryResult>;
  addPreferenceMemory: (
    params: z.infer<typeof PreferenceMemoryItemSchema>,
  ) => Promise<AddPreferenceMemoryResult>;
  listMemories: (params: ListMemoriesParams) => Promise<ListMemoriesResult>;
  queryTaxonomyOptions: (params: QueryTaxonomyOptionsParams) => Promise<QueryTaxonomyOptionsResult>;
  removeActivityMemory: (
    params: z.infer<typeof RemoveMemoryActionSchema>,
  ) => Promise<RemoveActivityMemoryResult>;
  removeContextMemory: (
    params: z.infer<typeof RemoveMemoryActionSchema>,
  ) => Promise<RemoveContextMemoryResult>;
  removeIdentityMemory: (
    params: z.infer<typeof RemoveIdentityActionSchema>,
  ) => Promise<RemoveIdentityMemoryResult>;
  removePreferenceMemory: (
    params: z.infer<typeof RemoveMemoryActionSchema>,
  ) => Promise<RemovePreferenceMemoryResult>;
  searchMemory: (params: SearchMemoryParams) => Promise<SearchMemoryResult>;
  updateActivityMemory: (
    params: z.output<typeof UpdateActivityToolInputSchema>,
  ) => Promise<UpdateActivityMemoryResult>;
  updateContextMemory: (
    params: z.output<typeof UpdateContextToolInputSchema>,
  ) => Promise<UpdateContextMemoryResult>;
  updateIdentityMemory: (
    params: z.output<typeof UpdateIdentityToolInputSchema>,
  ) => Promise<UpdateIdentityMemoryResult>;
  updatePreferenceMemory: (
    params: z.output<typeof UpdatePreferenceToolInputSchema>,
  ) => Promise<UpdatePreferenceMemoryResult>;
}

export type MemoryToolPermission = 'read-only' | 'read-write';

export interface MemoryExecutionRuntimeOptions {
  service: MemoryRuntimeService;
  toolPermission?: MemoryToolPermission;
}

const READ_ONLY_RESULT: BuiltinServerRuntimeOutput = {
  content: 'Memory tool is in read-only mode for this chat',
  success: false,
};

/** Layer-specific id key a write result reports, e.g. `contextId`. */
type LayerIdKey = 'activityId' | 'contextId' | 'preferenceId';

export class MemoryExecutionRuntime {
  private service: MemoryRuntimeService;
  private toolPermission: MemoryToolPermission;

  constructor(options: MemoryExecutionRuntimeOptions) {
    this.service = options.service;
    this.toolPermission = options.toolPermission ?? 'read-write';
  }

  private get isReadOnly() {
    return this.toolPermission === 'read-only';
  }

  async searchUserMemory(params: SearchMemoryParams): Promise<BuiltinServerRuntimeOutput> {
    try {
      const result = await this.service.searchMemory(params);
      const formattedQuery = params.queries?.join(' | ') || 'facet-only search';

      const { meta: _meta, ...safeResult } = result;

      return {
        content: formatMemorySearchResults({ query: formattedQuery, results: result }),
        state: safeResult,
        success: true,
      };
    } catch (e) {
      return {
        content: `searchUserMemory with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async listUserMemories(params: ListMemoriesParams): Promise<BuiltinServerRuntimeOutput> {
    try {
      const input = listMemoriesSchema.parse(params);
      const result = await this.service.listMemories(input);

      return {
        content: formatMemoryListResults(result),
        state: result,
        success: true,
      };
    } catch (e) {
      return {
        content: `listUserMemories with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async queryTaxonomyOptions(
    params: QueryTaxonomyOptionsParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    try {
      const result = await this.service.queryTaxonomyOptions(params);

      return {
        content: JSON.stringify(result),
        state: result,
        success: true,
      };
    } catch (e) {
      return {
        content: `queryTaxonomyOptions with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async addContextMemory(
    params: z.infer<typeof ContextMemoryItemSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (this.isReadOnly) return READ_ONLY_RESULT;
    try {
      const input = ContextMemoryItemSchema.parse(params);
      const result = await this.service.addContextMemory(input);

      if (!result.success) {
        return { content: result.message, success: false };
      }

      return {
        content: `Context memory "${input.title}" saved with memoryId: "${result.memoryId}" and contextId: "${result.contextId}"`,
        state: { contextId: result.contextId, memoryId: result.memoryId },
        success: true,
      };
    } catch (e) {
      return {
        content: `addContextMemory with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async addActivityMemory(
    params: z.infer<typeof ActivityMemoryItemSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (this.isReadOnly) return READ_ONLY_RESULT;
    try {
      const input = ActivityMemoryItemSchema.parse(params);
      const result = await this.service.addActivityMemory(input);

      if (!result.success) {
        return { content: result.message, success: false };
      }

      return {
        content: `Activity memory "${input.title}" saved with memoryId: "${result.memoryId}" and activityId: "${result.activityId}"`,
        state: { activityId: result.activityId, memoryId: result.memoryId },
        success: true,
      };
    } catch (e) {
      return {
        content: `addActivityMemory with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async addIdentityMemory(
    params: z.infer<typeof AddIdentityActionSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (this.isReadOnly) return READ_ONLY_RESULT;
    try {
      const input = AddIdentityActionSchema.parse(params);
      const result = await this.service.addIdentityMemory(input);

      if (!result.success) {
        return { content: result.message, success: false };
      }

      return {
        content: `Identity memory "${input.title}" saved with memoryId: "${result.memoryId}" and identityId: "${result.identityId}"`,
        state: { identityId: result.identityId, memoryId: result.memoryId },
        success: true,
      };
    } catch (e) {
      return {
        content: `addIdentityMemory with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async addPreferenceMemory(
    params: z.infer<typeof PreferenceMemoryItemSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (this.isReadOnly) return READ_ONLY_RESULT;
    try {
      const input = PreferenceMemoryItemSchema.parse(params);
      const result = await this.service.addPreferenceMemory(input);

      if (!result.success) {
        return { content: result.message, success: false };
      }

      return {
        content: `Preference memory "${input.title}" saved with memoryId: "${result.memoryId}" and preferenceId: "${result.preferenceId}"`,
        state: { memoryId: result.memoryId, preferenceId: result.preferenceId },
        success: true,
      };
    } catch (e) {
      return {
        content: `addPreferenceMemory with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async updateIdentityMemory(
    params: z.input<typeof UpdateIdentityToolInputSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (this.isReadOnly) return READ_ONLY_RESULT;
    try {
      const input = UpdateIdentityToolInputSchema.parse(params);
      const result = await this.service.updateIdentityMemory(input);

      if (!result.success) {
        return { content: result.message, success: false };
      }

      return {
        content: `Identity memory updated: ${input.id}`,
        state: { identityId: input.id },
        success: true,
      };
    } catch (e) {
      return {
        content: `updateIdentityMemory with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async removeIdentityMemory(
    params: z.infer<typeof RemoveIdentityActionSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (this.isReadOnly) return READ_ONLY_RESULT;
    try {
      const input = RemoveIdentityActionSchema.parse(params);
      const result = await this.service.removeIdentityMemory(input);

      if (!result.success) {
        return { content: result.message, success: false };
      }

      return {
        content: `Identity memory removed: ${input.id}\nReason: ${input.reason}`,
        state: { identityId: input.id, reason: input.reason },
        success: true,
      };
    } catch (e) {
      return {
        content: `removeIdentityMemory with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }
  private async updateLayerMemory<T extends { id: string }>(options: {
    apiName: string;
    idKey: LayerIdKey;
    label: string;
    params: unknown;
    parse: (params: unknown) => T;
    run: (input: T) => Promise<{ message: string; success: boolean }>;
  }): Promise<BuiltinServerRuntimeOutput> {
    if (this.isReadOnly) return READ_ONLY_RESULT;
    try {
      const input = options.parse(options.params);
      const result = await options.run(input);

      if (!result.success) {
        return { content: result.message, success: false };
      }

      return {
        content: `${options.label} memory updated: ${input.id}`,
        state: { [options.idKey]: input.id },
        success: true,
      };
    } catch (e) {
      return {
        content: `${options.apiName} with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  private async removeLayerMemory(options: {
    apiName: string;
    idKey: LayerIdKey;
    label: string;
    params: z.infer<typeof RemoveMemoryActionSchema>;
    run: (
      input: z.infer<typeof RemoveMemoryActionSchema>,
    ) => Promise<{ message: string; success: boolean }>;
  }): Promise<BuiltinServerRuntimeOutput> {
    if (this.isReadOnly) return READ_ONLY_RESULT;
    try {
      const input = RemoveMemoryActionSchema.parse(options.params);
      const result = await options.run(input);

      if (!result.success) {
        return { content: result.message, success: false };
      }

      return {
        content: `${options.label} memory removed: ${input.id}\nReason: ${input.reason}`,
        state: { [options.idKey]: input.id, reason: input.reason },
        success: true,
      };
    } catch (e) {
      return {
        content: `${options.apiName} with error detail: ${(e as Error).message}`,
        success: false,
      };
    }
  }

  async updateContextMemory(
    params: z.input<typeof UpdateContextToolInputSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    return this.updateLayerMemory({
      apiName: 'updateContextMemory',
      idKey: 'contextId',
      label: 'Context',
      params,
      parse: (value) => UpdateContextToolInputSchema.parse(value),
      run: (input) => this.service.updateContextMemory(input),
    });
  }

  async removeContextMemory(
    params: z.infer<typeof RemoveMemoryActionSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    return this.removeLayerMemory({
      apiName: 'removeContextMemory',
      idKey: 'contextId',
      label: 'Context',
      params,
      run: (input) => this.service.removeContextMemory(input),
    });
  }

  async updatePreferenceMemory(
    params: z.input<typeof UpdatePreferenceToolInputSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    return this.updateLayerMemory({
      apiName: 'updatePreferenceMemory',
      idKey: 'preferenceId',
      label: 'Preference',
      params,
      parse: (value) => UpdatePreferenceToolInputSchema.parse(value),
      run: (input) => this.service.updatePreferenceMemory(input),
    });
  }

  async removePreferenceMemory(
    params: z.infer<typeof RemoveMemoryActionSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    return this.removeLayerMemory({
      apiName: 'removePreferenceMemory',
      idKey: 'preferenceId',
      label: 'Preference',
      params,
      run: (input) => this.service.removePreferenceMemory(input),
    });
  }

  async updateActivityMemory(
    params: z.input<typeof UpdateActivityToolInputSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    return this.updateLayerMemory({
      apiName: 'updateActivityMemory',
      idKey: 'activityId',
      label: 'Activity',
      params,
      parse: (value) => UpdateActivityToolInputSchema.parse(value),
      run: (input) => this.service.updateActivityMemory(input),
    });
  }

  async removeActivityMemory(
    params: z.infer<typeof RemoveMemoryActionSchema>,
  ): Promise<BuiltinServerRuntimeOutput> {
    return this.removeLayerMemory({
      apiName: 'removeActivityMemory',
      idKey: 'activityId',
      label: 'Activity',
      params,
      run: (input) => this.service.removeActivityMemory(input),
    });
  }
}
