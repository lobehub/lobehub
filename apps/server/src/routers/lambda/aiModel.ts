import { TRPCError } from '@trpc/server';
import {
  AiModelChatConfigWriteSchema,
  type AiModelSettingsWrite,
  AiModelSettingsWriteSchema,
  AiModelTypeSchema,
  type AiProviderModelListItem,
  CreateAiModelSchema,
  providerCardDeclaresEffort,
  ToggleAiModelEnableSchema,
  translateLegacyModelSettings,
  translateLegacyReasoningConfig,
  UpdateAiModelSchema,
} from 'model-bank';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { AiModelModel } from '@/database/models/aiModel';
import { UserModel } from '@/database/models/user';
import { AiInfraRepos } from '@/database/repositories/aiInfra';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { getUserScopedAiProviderModelList } from '@/server/services/aiProviderAccess';
import { type ProviderConfig } from '@/types/user/settings';

/**
 * Released clients still send the legacy effort extend params in model
 * settings; these schemas accept them and the procedures move them to
 * `settings.reasoningEffort` before saving.
 */
const CreateAiModelWriteSchema = CreateAiModelSchema.extend({
  settings: AiModelSettingsWriteSchema.optional(),
});
const UpdateAiModelWriteSchema = UpdateAiModelSchema.extend({
  settings: AiModelSettingsWriteSchema.optional(),
});

/**
 * One model of a `batchUpdateAiModels` batch, as the write accepts it:
 * `enabled`/`type` may be omitted (the DB keeps the stored value) and the
 * vendor-shaped fields a provider-sourced card carries — `pricing`,
 * `parameters`, `config` — pass through as they arrive. `settings` is the shape
 * the model controls render from, so a half-built card (e.g. a
 * `reasoningEffort` without `levels`) is rejected instead of being written and
 * later breaking the UI that reads it.
 */
type BatchUpdateAiModelInput = Partial<
  Omit<
    AiProviderModelListItem,
    'abilities' | 'config' | 'id' | 'parameters' | 'pricing' | 'settings'
  >
> & {
  abilities?: unknown;
  config?: unknown;
  id: string;
  parameters?: unknown;
  pricing?: unknown;
  settings?: unknown;
};

const BatchUpdateAiModelWriteSchema = z
  .object({
    id: z.string().min(1),
    settings: AiModelSettingsWriteSchema.nullish(),
  })
  .passthrough() as unknown as z.ZodType<BatchUpdateAiModelInput, BatchUpdateAiModelInput>;

/** Moves legacy effort extend params of a written `settings` to the new spec. */
const withCurrentSettings = <T extends { settings?: AiModelSettingsWrite }>(
  { settings, ...rest }: T,
  providerId: string,
  id: string,
) => {
  if (!settings) return rest;
  const cardDeclaresEffort = providerCardDeclaresEffort(providerId, id);
  return { ...rest, settings: translateLegacyModelSettings(settings, { cardDeclaresEffort }) };
};

const AI_MODEL_UNIQUE_CONSTRAINT = 'ai_models_id_provider_id_user_id_pk';

const getPostgresErrorField = (error: unknown, field: 'code' | 'constraint') => {
  let current = error;

  while (current && typeof current === 'object') {
    const value = (current as Record<string, unknown>)[field];
    if (typeof value === 'string') return value;

    current = (current as { cause?: unknown }).cause;
  }
};

const isDuplicateAiModelError = (error: unknown) =>
  getPostgresErrorField(error, 'code') === '23505' &&
  getPostgresErrorField(error, 'constraint') === AI_MODEL_UNIQUE_CONSTRAINT;

const throwDuplicateAiModelError = (id: string): never => {
  throw new TRPCError({
    code: 'CONFLICT',
    message: `Model "${id}" already exists`,
  });
};

const aiModelProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
  const { aiProvider } = await getServerGlobalConfig();

  return opts.next({
    ctx: {
      aiInfraRepos: new AiInfraRepos(
        ctx.serverDB,
        ctx.userId,
        aiProvider as Record<string, ProviderConfig>,
        wsId,
      ),
      aiModelModel: new AiModelModel(ctx.serverDB, ctx.userId, wsId),
      gateKeeper,
      userModel: new UserModel(ctx.serverDB, ctx.userId),
    },
  });
});

export const aiModelRouter = router({
  batchToggleAiModels: aiModelProcedure
    .use(withScopedPermission('ai_model:update'))
    .input(
      z.object({
        enabled: z.boolean(),
        id: z.string(),
        models: z.array(z.string()),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.aiModelModel.batchToggleAiModels(input.id, input.models, input.enabled);
    }),
  batchUpdateAiModels: aiModelProcedure
    .use(withScopedPermission('ai_model:update'))
    .input(
      z.object({
        id: z.string(),
        models: z.array(BatchUpdateAiModelWriteSchema),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const models = input.models.map((model) => {
        const settings = translateLegacyModelSettings(
          (model.settings ?? undefined) as AiModelSettingsWrite | undefined,
          { cardDeclaresEffort: providerCardDeclaresEffort(input.id, model.id) },
        );
        return settings ? { ...model, settings } : model;
      });
      return ctx.aiModelModel.batchUpdateAiModels(
        input.id,
        models as unknown as AiProviderModelListItem[],
      );
    }),

  // Model deletes are workspace-wide at the model layer (no per-user narrowing),
  // so they are Admin-or-higher in workspace mode, matching the provider
  // settings UI. Per-caller upserts (toggle/update/order) stay member-accessible.
  clearModelsByProvider: aiModelProcedure
    .use(withScopedPermission('ai_model:delete'))
    .use(requireWorkspaceRoleWhenScoped('admin'))
    .input(z.object({ providerId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      return ctx.aiModelModel.clearModelsByProvider(input.providerId);
    }),
  clearRemoteModels: aiModelProcedure
    .use(withScopedPermission('ai_model:delete'))
    .use(requireWorkspaceRoleWhenScoped('admin'))
    .input(z.object({ providerId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      return ctx.aiModelModel.clearRemoteModels(input.providerId);
    }),

  createAiModel: aiModelProcedure
    .use(withScopedPermission('ai_model:create'))
    .input(CreateAiModelWriteSchema)
    .mutation(async ({ input: rawInput, ctx }) => {
      const input = withCurrentSettings(rawInput, rawInput.providerId, rawInput.id);
      const existingModel = await ctx.aiModelModel.findByIdAndProvider(input.id, input.providerId);
      if (existingModel) {
        // A preference-only shell (just a saved reasoning config, hidden from
        // lists — e.g. left after clearing remote models) is not a real
        // duplicate: promote it into the custom model being created. `update`
        // upserts and shallow-merges `config`, preserving the chatConfig.
        if (!AiModelModel.isPreferenceOnlyRow(existingModel)) {
          throwDuplicateAiModelError(input.id);
        }

        // enabled defaults to true, matching the plain create() path
        // (CreateAiModelSchema carries no enabled field)
        await ctx.aiModelModel.update(input.id, input.providerId, {
          ...input,
          enabled: true,
          source: 'custom',
        });
        return input.id;
      }

      try {
        const data = await ctx.aiModelModel.create(input);

        return data?.id;
      } catch (error) {
        if (isDuplicateAiModelError(error)) throwDuplicateAiModelError(input.id);

        throw error;
      }
    }),

  getAiModelById: aiModelProcedure
    .input(z.object({ id: z.string() }))

    .query(async ({ input, ctx }) => {
      return ctx.aiModelModel.findById(input.id);
    }),

  // Personal-scope by design (workspaceId ignored): the user's default reasoning
  // params for a model instance are keyed by userId + providerId + modelId and
  // shared across workspaces. See AiModelModel.getModelReasoningConfig.
  getAiModelReasoningConfig: aiModelProcedure
    .input(z.object({ id: z.string(), providerId: z.string() }))
    .query(async ({ input, ctx }) => {
      return await ctx.aiModelModel.getModelReasoningConfig(input.id, input.providerId);
    }),

  getAiProviderModelList: aiModelProcedure
    .input(
      z.object({
        enabled: z.boolean().optional(),
        id: z.string(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
        type: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }): Promise<AiProviderModelListItem[]> => {
      const options = {
        enabled: input.enabled,
        limit: input.limit,
        offset: input.offset,
        type: input.type,
      };

      return getUserScopedAiProviderModelList(ctx.userId, input.id, options, (scopedOptions) =>
        ctx.aiInfraRepos.getAiProviderModelList(input.id, scopedOptions),
      );
    }),

  removeAiModel: aiModelProcedure
    .use(withScopedPermission('ai_model:delete'))
    .use(requireWorkspaceRoleWhenScoped('admin'))
    .input(z.object({ id: z.string(), providerId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      return ctx.aiModelModel.delete(input.id, input.providerId);
    }),

  toggleModelEnabled: aiModelProcedure
    .use(withScopedPermission('ai_model:update'))
    .input(ToggleAiModelEnableSchema)
    .mutation(async ({ input, ctx }) => {
      return ctx.aiModelModel.toggleModelEnabled(input);
    }),

  updateAiModel: aiModelProcedure
    .use(withScopedPermission('ai_model:update'))
    .input(
      z.object({
        id: z.string(),
        providerId: z.string(),
        value: UpdateAiModelWriteSchema,
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const value = withCurrentSettings(input.value, input.providerId, input.id);
      return ctx.aiModelModel.update(input.id, input.providerId, value);
    }),

  // Intentionally NOT gated by `ai_model:update`: this writes a personal
  // preference (scoped by userId with workspaceId NULL, see
  // AiModelModel.updateModelReasoningConfig), so workspace members without the
  // shared model-management permission must still be able to save it. Matches
  // the ungated getAiModelReasoningConfig read above.
  updateAiModelReasoningConfig: aiModelProcedure
    .input(
      z.object({
        id: z.string(),
        providerId: z.string(),
        value: AiModelChatConfigWriteSchema,
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const value = translateLegacyReasoningConfig(input.value, {
        model: input.id,
        provider: input.providerId,
      });
      return ctx.aiModelModel.updateModelReasoningConfig(input.id, input.providerId, value);
    }),

  updateAiModelOrder: aiModelProcedure
    .use(withScopedPermission('ai_model:update'))
    .input(
      z.object({
        providerId: z.string(),
        sortMap: z.array(
          z.object({
            id: z.string(),
            sort: z.number(),
            type: AiModelTypeSchema.optional(),
          }),
        ),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.aiModelModel.updateModelsOrder(input.providerId, input.sortMap);
    }),
});

export type AiModelRouter = typeof aiModelRouter;
