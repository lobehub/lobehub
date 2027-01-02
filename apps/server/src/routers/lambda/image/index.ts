import { BRANDING_PROVIDER, ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';
import { isLobeHubModelAvailable, loadModels } from '@lobechat/business-model-bank/model-config';
import { resolveBusinessModelMapping } from '@lobechat/business-model-runtime';
import { ChatErrorType } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { and, eq } from 'drizzle-orm';
import { isAiModelVisible } from 'model-bank/aiModel';
import pMap from 'p-map';
import { z } from 'zod';

import { chargeAfterGenerate } from '@/business/server/image-generation/chargeAfterGenerate';
import { chargeBeforeGenerate } from '@/business/server/image-generation/chargeBeforeGenerate';
import { resolveBusinessImageModel } from '@/business/server/image-generation/resolveImageModel';
import { checkFileStorageUsage } from '@/business/server/trpc-middlewares/lambda';
import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AsyncTaskModel } from '@/database/models/asyncTask';
import { GenerationTopicModel } from '@/database/models/generationTopic';
import { UserModel } from '@/database/models/user';
import { AiInfraRepos } from '@/database/repositories/aiInfra';
import { type NewGeneration, type NewGenerationBatch } from '@/database/schemas';
import { asyncTasks, generationBatches, generations } from '@/database/schemas';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { createAsyncCaller } from '@/server/routers/async/caller';
import {
  isAsyncCallRejectedBeforeRun,
  keepAliveForAsyncRejection,
} from '@/server/routers/async/rejection';
import { getUserScopedAiProviderRuntimeState } from '@/server/services/aiProviderAccess';
import { FileService } from '@/server/services/file';
import {
  assertVisitorGenerationInput,
  assertVisitorGenerationScope,
} from '@/server/services/generation/visitor';
import { loadVisitorGenerationModels } from '@/server/services/generation/visitorModels';
import {
  AsyncTaskError,
  AsyncTaskErrorType,
  AsyncTaskStatus,
  AsyncTaskType,
} from '@/types/asyncTask';
import { type ProviderConfig } from '@/types/user/settings';
import { resolveImageModelSelection } from '@/utils/defaultImageModel';
import { normalizeImageGenerationParams } from '@/utils/normalizeImageGenerationParams';
import { generateUniqueSeeds } from '@/utils/number';

import { buildEnabledImageProviderModels, resolveMaxReferenceImages } from './defaultModel';
import type { DynamicImageParamAdjustment } from './utils';
import {
  applyLookupPricingParamDefaults,
  countReferenceImages,
  extractImageSizingParams,
  findImageTaskViolation,
  findUnsupportedImageParams,
  findUnsupportedLookupPricingParam,
  NON_STRIPPABLE_DYNAMIC_IMAGE_PARAMS,
  normalizeDynamicImageReferenceParams,
  sanitizeDynamicImageParamValues,
  validateNoUrlsInConfig,
} from './utils';

const log = debug('lobe-image:lambda');

/** Bounds the task updates and refunds when failing a large batch at once. */
const FAIL_UNSTARTED_CONCURRENCY = 5;

const imageProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      asyncTaskModel: new AsyncTaskModel(ctx.serverDB, ctx.userId, wsId),
      fileService: new FileService(ctx.serverDB, ctx.userId, wsId),
      generationTopicModel: new GenerationTopicModel(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

// Generated images land in storage through `FileService`, which has no quota
// gate of its own — blocking there would fail after the model call is already
// paid for. Admit at submission instead: refuse to start when storage is
// already full, and let an in-flight generation finish.
const imageCreateProcedure = imageProcedure
  .use(withScopedPermission('file:upload'))
  .use(checkFileStorageUsage);

const createImageInputSchema = z.object({
  generationTopicId: z.string(),
  imageNum: z.number(),
  /**
   * Omit (together with or without `provider`) to let the server pick the user's default image
   * model with the same rule as the image page, see `resolveImageModelSelection`.
   */
  model: z.string().optional(),
  params: z
    .object({
      cfg: z.number().optional(),
      height: z.number().optional(),
      imageUrls: z.array(z.string()).optional(),
      prompt: z.string().refine((prompt) => prompt.trim().length > 0, 'prompt is required'),
      seed: z.number().nullish(),
      steps: z.number().optional(),
      width: z.number().optional(),
    })
    .passthrough(),
  /** Omit to use the first enabled provider serving `model`, or the default image model. */
  provider: z.string().optional(),
  /**
   * The user's own request in their words, sent by the chat image tool. Only informs server-side
   * model routing; it is neither stored on the batch nor sent to the image provider.
   */
  userRequest: z.string().optional(),
});
export type CreateImageServicePayload = z.infer<typeof createImageInputSchema>;

const isErrorBatchResult = (
  result: unknown,
): result is {
  data: {
    batch: NewGenerationBatch;
    generations: NewGeneration[];
  };
  success: true;
} =>
  typeof result === 'object' &&
  result !== null &&
  'data' in result &&
  'success' in result &&
  result.success === true;

export const imageRouter = router({
  createImage: imageCreateProcedure
    .input(createImageInputSchema)
    .mutation(async ({ input, ctx }) => {
      const { userId, serverDB, asyncTaskModel, fileService, generationTopicModel } = ctx;
      const wsId = ctx.workspaceId ?? undefined;
      const { generationTopicId, imageNum } = input;
      let params = input.params;
      const visitor = ctx.spendOrigin?.visitorShare;
      if (visitor) {
        if (!ctx.generationShareScope?.topicId || ctx.generationShareScope.type !== 'image')
          throw new TRPCError({ code: 'FORBIDDEN' });
        assertVisitorGenerationScope(ctx.spendOrigin, input.provider ?? '', userId, wsId);
        assertVisitorGenerationInput(params);
      }
      // Load the visitor's access-filtered managed catalog once, deriving the visible list for
      // manual selection while reusing the full list for dynamically routed hidden models.
      const allManagedModels = visitor
        ? await loadVisitorGenerationModels(userId, 'image', { includeInvisible: true })
        : undefined;
      const managedModels = allManagedModels?.filter(isAiModelVisible);

      log('Starting image creation process, input: %O', input);

      const { aiProvider } = await getServerGlobalConfig();
      const aiInfraRepos = new AiInfraRepos(
        serverDB,
        userId,
        aiProvider as Record<string, ProviderConfig>,
        wsId,
      );

      // Callers such as `lh gen image` or the chat image tool may omit the model/provider or pass
      // a business-managed virtual model id; give the business slot first refusal, then fall back
      // to the image page's default rule when model or provider is still unspecified.
      let model = input.model;
      let provider = input.provider;
      let routedRequestedModelId: string | undefined;
      let isDynamicallyRouted = false;
      let enabledProviderModelsPromise:
        Promise<ReturnType<typeof buildEnabledImageProviderModels>> | undefined;
      const getEnabledProviderModels = () => {
        if (managedModels)
          return Promise.resolve([
            {
              children: managedModels.map((item) => {
                const maxReferenceImages = resolveMaxReferenceImages(item);
                return maxReferenceImages === undefined
                  ? { id: item.id }
                  : { id: item.id, maxReferenceImages };
              }),
              id: BRANDING_PROVIDER,
            },
          ]);
        if (!enabledProviderModelsPromise) {
          enabledProviderModelsPromise = getUserScopedAiProviderRuntimeState(userId, () =>
            aiInfraRepos.getAiProviderRuntimeState(),
          ).then(buildEnabledImageProviderModels);
        }
        return enabledProviderModelsPromise;
      };
      const referenceImageCount = countReferenceImages(params);
      const imageParams = extractImageSizingParams(params);

      const businessSelection = await resolveBusinessImageModel({
        getEnabledProviderModels,
        hasReferenceImage: referenceImageCount > 0,
        ...(imageParams && { imageParams }),
        model,
        prompt: params.prompt,
        provider,
        referenceImageCount,
        ...(visitor && { serverManagedOnly: true }),
        userId,
        userRequest: input.userRequest?.trim() || undefined,
        workspaceId: wsId,
      });

      if (businessSelection) {
        model = businessSelection.model;
        provider = businessSelection.provider;
        routedRequestedModelId = businessSelection.requestedModelId;
        isDynamicallyRouted = true;
        if (businessSelection.overrideParams) {
          params = { ...params, ...businessSelection.overrideParams };
        }
        log('Resolved business image model selection: %s/%s', provider, model);
      } else if (!model || !provider) {
        const enabledProviderModels = await getEnabledProviderModels();
        const selection = resolveImageModelSelection(enabledProviderModels, { model, provider });
        if (!selection) {
          const requested = [provider, model].filter(Boolean).join('/');
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: requested
              ? `No enabled image model matched ${requested}.`
              : 'No enabled image model is available.',
          });
        }
        ({ model, provider } = selection);
        log('Resolved image model selection: %s/%s', provider, model);
      }

      const { resolvedModelId } = await resolveBusinessModelMapping(provider, model);

      // Reject lobehub model ids that are no longer in the model bank so callers get a
      // clear error instead of an opaque downstream failure when the underlying channel
      // can't serve the requested id.
      if (
        provider === BRANDING_PROVIDER &&
        !(await isLobeHubModelAvailable(resolvedModelId, 'image', {
          getUserEmail: async () => (await UserModel.findById(serverDB, userId))?.email,
        }))
      ) {
        throw new TRPCError({
          cause: { data: { modelType: 'image', requestedModel: model } },
          code: 'BAD_REQUEST',
          message: ChatErrorType.LobeHubModelDeprecated,
        });
      }

      // Reject params the model does not declare before anything is queued or charged. The
      // schema comes from the same merged model list the image page and image tool read, so a
      // user-customized model is validated against its own declaration. Models without a
      // declared schema (e.g. custom ids) are passed through unchanged.
      const cards =
        managedModels ?? (await aiInfraRepos.getAiProviderModelList(provider, { type: 'image' }));
      let modelCard: { id: string; parameters?: object } | undefined = cards.find(
        (item) => item.id === model,
      );
      if (!modelCard) {
        if (visitor) {
          if (isDynamicallyRouted && provider === BRANDING_PROVIDER && allManagedModels) {
            modelCard =
              allManagedModels.find((item) => item.id === model) ??
              allManagedModels.find((item) => item.id === resolvedModelId);
          }
        } else if (isDynamicallyRouted || provider === BRANDING_PROVIDER) {
          // Hidden enabled catalog cards (`visible: false`) are omitted from picker lists;
          // resolve them here so parameter validation and reference limits still apply while
          // leaving unlisted custom model ids untouched.
          const catalog = await loadModels();
          const matchesCatalogImage = (item: (typeof catalog)[number], targetId: string) =>
            item.providerId === provider &&
            item.type === 'image' &&
            item.enabled !== false &&
            item.id === targetId;
          modelCard =
            catalog.find((item) => matchesCatalogImage(item, model)) ??
            catalog.find((item) => matchesCatalogImage(item, resolvedModelId));
        }
      }
      if (visitor && (!modelCard || provider !== BRANDING_PROVIDER))
        throw new TRPCError({ code: 'FORBIDDEN' });
      const parametersSchema =
        modelCard && 'parameters' in modelCard
          ? (modelCard.parameters as Record<string, unknown> | undefined)
          : undefined;
      if (parametersSchema) {
        if (isDynamicallyRouted) {
          params = normalizeDynamicImageReferenceParams(params, parametersSchema);
        }

        const imageUrlsSchema =
          'imageUrls' in parametersSchema
            ? (parametersSchema.imageUrls as { maxCount?: number } | undefined)
            : undefined;
        const maxReferenceImages = imageUrlsSchema?.maxCount;
        if (
          typeof maxReferenceImages === 'number' &&
          Array.isArray(params.imageUrls) &&
          params.imageUrls.length > maxReferenceImages
        ) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Too many reference images for ${model}: received ${params.imageUrls.length}, maximum supported is ${maxReferenceImages}.`,
          });
        }

        const unsupportedParams = findUnsupportedImageParams(params, parametersSchema);
        if (unsupportedParams.length > 0) {
          if (isDynamicallyRouted) {
            // Dynamically routed callers cannot predict optional formatting/sizing keys ahead of
            // time, so strip only non-semantic optional parameters; reference images and task
            // directives (`imageUrl`, `imageUrls`, `imageTask`, `layerCount`) must fail loudly
            // rather than silently producing an unrelated image.
            const blockingUnsupported = unsupportedParams.filter((key) =>
              NON_STRIPPABLE_DYNAMIC_IMAGE_PARAMS.has(key),
            );
            if (blockingUnsupported.length > 0) {
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message: `Unsupported parameters for ${model}: ${blockingUnsupported.join(', ')}. Supported: ${Object.keys(parametersSchema).join(', ')}`,
              });
            }

            const unsupportedSet = new Set(unsupportedParams);
            params = Object.fromEntries(
              Object.entries(params).filter(([key]) => !unsupportedSet.has(key)),
            ) as typeof params;
          } else {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: `Unsupported parameters for ${model}: ${unsupportedParams.join(', ')}. Supported: ${Object.keys(parametersSchema).join(', ')}`,
            });
          }
        }

        if (isDynamicallyRouted) {
          const adjustments: DynamicImageParamAdjustment[] = [];
          params = sanitizeDynamicImageParamValues(params, parametersSchema, adjustments);
          if (adjustments.length > 0) {
            log('Sanitized dynamic image params for %s/%s: %O', provider, model, adjustments);
          }
        }

        if (
          !isDynamicallyRouted &&
          provider === 'openai' &&
          params.background !== undefined &&
          [
            'gpt-image-2',
            'gpt-image-2.5-flare',
            'gpt-image-2.5-sunburst',
            'gpt-image-2.6-flare',
            'gpt-image-2.6-sunburst',
          ].includes(model) &&
          'background' in parametersSchema
        ) {
          const supported = (parametersSchema.background as { enum?: unknown[] } | undefined)?.enum;
          if (Array.isArray(supported) && !supported.includes(params.background)) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: `Unsupported background for ${model}. Supported values: ${supported.join(', ')}`,
            });
          }
        }

        const imageTaskViolation = findImageTaskViolation(params, imageNum, parametersSchema);
        if (imageTaskViolation) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: imageTaskViolation });
        }
      }

      // Old clients and API callers may still send a static size with GIF output. Keep the
      // stored batch and queued request consistent with the runtime's automatic GIF sizing.
      params = normalizeImageGenerationParams(params, resolvedModelId);

      // Normalize reference image addresses, store S3 keys uniformly (avoid storing expiring presigned URLs in database)
      let configForDatabase = { ...params };
      // 1) Process multiple images in imageUrls
      if (Array.isArray(params.imageUrls) && params.imageUrls.length > 0) {
        log('Converting imageUrls to S3 keys for database storage: %O', params.imageUrls);
        try {
          const imageKeysWithNull = await Promise.all(
            params.imageUrls.map(async (url) => {
              const key = await fileService.getKeyFromFullUrl(url);
              if (key) {
                log('Converted URL %s to key %s', url, key);
              } else {
                log('Failed to extract key from URL: %s', url);
              }
              return key;
            }),
          );
          const imageKeys = imageKeysWithNull.filter((key): key is string => key !== null);

          configForDatabase = {
            ...configForDatabase,
            imageUrls: imageKeys,
          };
          log('Successfully converted imageUrls to keys for database: %O', imageKeys);
        } catch (error) {
          console.error('Error converting imageUrls to keys: %O', error);
          console.error('Keeping original imageUrls due to conversion error');
        }
      }
      // 2) Process single image in imageUrl
      if (typeof params.imageUrl === 'string' && params.imageUrl) {
        try {
          const key = await fileService.getKeyFromFullUrl(params.imageUrl);
          if (key) {
            log('Converted single imageUrl to key: %s -> %s', params.imageUrl, key);
            configForDatabase = { ...configForDatabase, imageUrl: key };
          } else {
            log('Failed to extract key from single imageUrl: %s', params.imageUrl);
          }
        } catch (error) {
          console.error('Error converting imageUrl to key: %O', error);
          // Keep original value if conversion fails
        }
      }

      // In development, convert localhost proxy URLs to S3 URLs for async task access
      let generationParams = params;
      if (process.env.NODE_ENV === 'development') {
        const updates: Record<string, unknown> = {};

        // Handle single imageUrl: localhost/f/{id} -> S3 URL
        if (typeof params.imageUrl === 'string' && params.imageUrl) {
          const s3Url = await fileService.getFullFileUrl(configForDatabase.imageUrl as string);
          if (s3Url) {
            log('Dev: converted proxy URL to S3 URL: %s -> %s', params.imageUrl, s3Url);
            updates.imageUrl = s3Url;
          }
        }

        // Handle multiple imageUrls
        if (Array.isArray(params.imageUrls) && params.imageUrls.length > 0) {
          const s3Urls = await Promise.all(
            (configForDatabase.imageUrls as string[]).map((key) => fileService.getFullFileUrl(key)),
          );
          log('Dev: converted proxy URLs to S3 URLs: %O', s3Urls);
          updates.imageUrls = s3Urls;
        }

        if (Object.keys(updates).length > 0) {
          generationParams = { ...params, ...updates };
        }
      }

      // Defensive check: ensure no full URLs enter the database
      validateNoUrlsInConfig(configForDatabase, 'configForDatabase');

      // Backfill lookup-pricing params (e.g. quality/resolution) from model
      // card defaults so omitted optional parameters don't break cost
      // computation before charging. Use the resolved model ID so business
      // aliases without their own model-bank card still resolve pricing.
      generationParams = await applyLookupPricingParamDefaults(
        generationParams,
        resolvedModelId,
        provider,
      );

      // Reject lookup-priced values the price table has no entry for (e.g. `resolution: "1k"`
      // when prices are keyed `1K`) before charging, instead of an opaque cost-computation 400.
      // Only where precharge computes a price: without business features nothing is priced, and
      // provider-valid values the table omits (e.g. xAI `quality: "auto"`) must keep working.
      let unsupportedLookup = ENABLE_BUSINESS_FEATURES
        ? await findUnsupportedLookupPricingParam(generationParams, resolvedModelId, provider)
        : undefined;
      if (unsupportedLookup && isDynamicallyRouted) {
        // On dynamically routed requests, optional param values absent from the target
        // model's lookup price table (e.g. enum/price-table drift or a card without an enum)
        // fall back to the target model's defaults instead of failing precharge. Loop until
        // no further offending keys can be removed because `findUnsupportedLookupPricingParam`
        // reports one param at a time.
        const strippedLookupKeys = new Set<string>();
        while (unsupportedLookup) {
          const offendingKeys = unsupportedLookup.param
            .split(' + ')
            .filter(
              (key) =>
                !NON_STRIPPABLE_DYNAMIC_IMAGE_PARAMS.has(key) && !strippedLookupKeys.has(key),
            );
          if (offendingKeys.length === 0) break;

          for (const key of offendingKeys) strippedLookupKeys.add(key);
          const strippedParams = Object.fromEntries(
            Object.entries(generationParams).filter(([key]) => !strippedLookupKeys.has(key)),
          ) as typeof generationParams;
          generationParams = await applyLookupPricingParamDefaults(
            strippedParams,
            resolvedModelId,
            provider,
          );
          configForDatabase = Object.fromEntries(
            Object.entries(configForDatabase).filter(([key]) => !strippedLookupKeys.has(key)),
          ) as typeof configForDatabase;
          unsupportedLookup = await findUnsupportedLookupPricingParam(
            generationParams,
            resolvedModelId,
            provider,
          );
        }

        if (strippedLookupKeys.size > 0) {
          log('Reset unpriced dynamic lookup params for %s/%s to defaults: %O', provider, model, [
            ...strippedLookupKeys,
          ]);
        }
      }
      if (unsupportedLookup) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Unsupported ${unsupportedLookup.param} "${unsupportedLookup.value}" for ${model}. Supported values: ${unsupportedLookup.supported.join(', ')}`,
        });
      }

      const generationTopic = await generationTopicModel.findById(generationTopicId);
      if (
        !generationTopic ||
        (visitor &&
          (generationTopic.userId !== userId ||
            generationTopic.workspaceId !== visitor.workspaceId ||
            generationTopic.type !== 'image' ||
            (wsId && generationTopic.visibility !== 'private')))
      ) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Invalid generation topic' });
      }

      const chargeResult = await chargeBeforeGenerate({
        clientIp: ctx.clientIp,
        configForDatabase,
        generationParams,
        generationTopicId,
        imageNum,
        model,
        provider,
        ...(routedRequestedModelId ? { requestedModelId: routedRequestedModelId } : {}),
        spendOrigin: ctx.spendOrigin,
        userId,
        workspaceId: wsId,
      });
      // An error batch (insufficient budget / cooldown / frozen workspace) is
      // returned to the client as-is.
      if (isErrorBatchResult(chargeResult)) {
        return chargeResult;
      }
      // Otherwise, opaque per-generation billing handles to thread through each
      // asyncTask so the completion charge can reconcile against them.
      const prechargeItems =
        chargeResult && 'prechargeItems' in chargeResult ? chargeResult.prechargeItems : undefined;

      // Step 1: Atomically create all database records in a transaction
      const { batch: createdBatch, generationsWithTasks } = await serverDB
        .transaction(async (tx) => {
          log('Starting database transaction for image generation');

          // 1. Create generationBatch
          const newBatch: NewGenerationBatch = {
            config: configForDatabase,
            generationTopicId,
            height: params.height,
            model,
            prompt: params.prompt,
            provider,
            userId,
            workspaceId: wsId,
            width: params.width, // Use converted config for database storage
          };
          log('Creating generation batch: %O', newBatch);
          const [batch] = await tx.insert(generationBatches).values(newBatch).returning();
          log('Generation batch created successfully: %s', batch.id);

          // 2. Create generations
          const seeds =
            'seed' in params
              ? generateUniqueSeeds(imageNum)
              : Array.from({ length: imageNum }, () => null);
          const newGenerations: NewGeneration[] = Array.from({ length: imageNum }, (_, index) => {
            return {
              generationBatchId: batch.id,
              seed: seeds[index],
              userId,
              workspaceId: wsId,
            };
          });

          log('Creating %d generations for batch: %s', newGenerations.length, batch.id);
          const createdGenerations = await tx
            .insert(generations)
            .values(newGenerations)
            .returning();
          log(
            'Generations created successfully: %O',
            createdGenerations.map((g) => g.id),
          );

          // 3. Concurrently create asyncTask for each generation (within transaction)
          log('Creating async tasks for generations');
          const generationsWithTasks = await Promise.all(
            createdGenerations.map(async (generation, index) => {
              // Create asyncTask directly in transaction, carrying this
              // generation's billing handle (if any) for the completion charge.
              // Presence check (not truthiness): handles are opaque, so falsy
              // values like 0 or '' must still be stored verbatim.
              const prechargeItem = prechargeItems?.[index];
              // The completion charge runs in the async router, which no longer
              // sees this request; carry the origin attribution on the task so
              // it can still be stamped on the spend log. Stored independently
              // of `precharge` because paths without a billing handle (free /
              // unpriced models) still charge at completion.
              const taskMetadata = {
                ...(prechargeItem === undefined ? {} : { precharge: prechargeItem }),
                ...(routedRequestedModelId ? { requestedModelId: routedRequestedModelId } : {}),
                ...(visitor && { shareTopicId: ctx.generationShareScope?.topicId }),
                ...(ctx.spendOrigin ? { spendOrigin: ctx.spendOrigin } : {}),
              };
              const [createdAsyncTask] = await tx
                .insert(asyncTasks)
                .values({
                  metadata: Object.keys(taskMetadata).length === 0 ? undefined : taskMetadata,
                  status: AsyncTaskStatus.Pending,
                  type: AsyncTaskType.ImageGeneration,
                  userId,
                  workspaceId: wsId,
                })
                .returning();

              const asyncTaskId = createdAsyncTask.id;
              log('Created async task %s for generation %s', asyncTaskId, generation.id);

              // Update generation's asyncTaskId
              await tx
                .update(generations)
                .set({ asyncTaskId })
                .where(and(eq(generations.id, generation.id), eq(generations.userId, userId)));

              return { asyncTaskId, generation };
            }),
          );
          log('All async tasks created in transaction');

          return {
            batch,
            generationsWithTasks,
          };
        })
        .catch(async (error: unknown) => {
          if (visitor && prechargeItems) {
            await Promise.all(
              prechargeItems.map((prechargeResult) =>
                chargeAfterGenerate({
                  isError: true,
                  metadata: {
                    ...ctx.spendOrigin,
                    asyncTaskId: '',
                    generationBatchId: '',
                    modelId: resolvedModelId,
                  },
                  prechargeResult,
                  provider,
                  userId,
                  workspaceId: wsId,
                }),
              ),
            );
          }
          throw error;
        });

      log('Database transaction completed successfully. Starting async task triggers directly.');

      // Step 2: Trigger background image generation tasks.
      log('Starting async image generation tasks');

      /**
       * Marks tasks the async router never ran as failed and reconciles their
       * billing: with no async run, its failure handling cannot fire for them.
       */
      const failUnstartedTasks = async (
        tasks: { asyncTaskId: string; index: number }[],
        error: unknown,
      ) => {
        const message =
          'start async task error: ' + (error instanceof Error ? error.message : 'Unknown error');

        // Once a worker claimed the task it owns its result and billing, even if dispatch failed.
        if (visitor) {
          const pending = await pMap(
            tasks,
            async (task) => await asyncTaskModel.claimPending(task.asyncTaskId),
            { concurrency: FAIL_UNSTARTED_CONCURRENCY },
          );
          tasks = tasks.filter((_, index) => pending[index]);
        }
        await pMap(
          tasks,
          async ({ asyncTaskId }) => {
            try {
              await asyncTaskModel.update(asyncTaskId, {
                error: new AsyncTaskError(AsyncTaskErrorType.ServerError, message),
                status: AsyncTaskStatus.Error,
              });
            } catch (updateError) {
              console.error('Failed to update task status:', updateError);
            }
          },
          { concurrency: FAIL_UNSTARTED_CONCURRENCY },
        );

        if (!ENABLE_BUSINESS_FEATURES || !prechargeItems?.length) return;

        await pMap(
          tasks,
          async ({ asyncTaskId, index }) => {
            const prechargeItem = prechargeItems[index];
            if (prechargeItem === undefined) return;
            try {
              await chargeAfterGenerate({
                isError: true,
                metadata: {
                  ...ctx.spendOrigin,
                  asyncTaskId,
                  generationBatchId: createdBatch.id,
                  modelId: model,
                  topicId: generationTopicId,
                },
                prechargeResult: prechargeItem,
                provider,
                userId,
                workspaceId: wsId,
              });
            } catch (chargeError) {
              console.error('Failed to reconcile billing for failed task:', chargeError);
            }
          },
          { concurrency: FAIL_UNSTARTED_CONCURRENCY },
        );
      };

      try {
        log('Creating unified async caller for userId: %s', userId);

        // Async router will read keyVaults from DB, no need to pass jwtPayload
        const asyncCaller = await createAsyncCaller({
          userId: ctx.userId,
        });

        log('Unified async caller created successfully for userId: %s', ctx.userId);
        log('Processing %d async image generation tasks', generationsWithTasks.length);

        // Fire-and-forget: trigger async tasks without awaiting. The async router
        // handles them independently; the response only waits briefly for a refusal.
        generationsWithTasks.forEach(({ generation, asyncTaskId }, index) => {
          log('Starting background async task %s for generation %s', asyncTaskId, generation.id);

          const call = asyncCaller.image.createImage({
            generationBatchId: createdBatch.id,
            generationId: generation.id,
            generationTopicId,
            model,
            params: generationParams,
            provider,
            taskId: asyncTaskId,
            workspaceId: wsId,
          });
          const handled = call
            // The async router owns the task's status and billing once the request
            // reaches it; a failed HTTP response here (e.g. a proxy timing out a
            // long generation) does not mean the task failed, so only log it.
            // A call its auth middleware refused never ran, so fail that task now
            // instead of leaving it pending until the status poll times it out.
            .catch(async (error: unknown) => {
              console.error('Async image task %s request failed: %O', asyncTaskId, error);
              if (isAsyncCallRejectedBeforeRun(error))
                await failUnstartedTasks([{ asyncTaskId, index }], error);
            });
          keepAliveForAsyncRejection(call, handled);
        });

        log('All %d background async image generation tasks started', generationsWithTasks.length);
      } catch (e) {
        console.error('Failed to process async tasks: %O', e);

        await failUnstartedTasks(
          generationsWithTasks.map(({ asyncTaskId }, index) => ({ asyncTaskId, index })),
          e,
        );
      }

      const createdGenerations = generationsWithTasks.map((item) => ({
        ...item.generation,
        asyncTaskId: item.asyncTaskId,
      }));
      log('Image creation process completed successfully: %O', {
        batchId: createdBatch.id,
        generationCount: createdGenerations.length,
        generationIds: createdGenerations.map((g) => g.id),
      });

      return {
        data: {
          batch: createdBatch,
          generations: createdGenerations,
        },
        success: true,
      };
    }),
});

export type ImageRouter = typeof imageRouter;
