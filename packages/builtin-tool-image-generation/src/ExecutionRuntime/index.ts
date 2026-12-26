import {
  type AsyncTaskError,
  AsyncTaskErrorType,
  AsyncTaskStatus,
  type BuiltinServerRuntimeOutput,
} from '@lobechat/types';
import type { RuntimeImageGenParams } from 'model-bank';
import { extractDefaultValues } from 'model-bank';

import { parseStorageBlock } from '../storageBlock';
import type {
  GeneratedImageTask,
  GenerateImageParams,
  GenerateImageState,
  GetImageGenerationStatusParams,
  GetImageGenerationStatusState,
  GetImageModelParametersParams,
  GetImageModelParametersState,
  ImageGenerationCreateImagePayload,
  ImageGenerationCreateImageResult,
  ListImageModelsParams,
  ListImageModelsState,
} from '../types';

const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 50;
const MAX_PARAMETER_LOOKUP_LIMIT = 200;
const DEFAULT_IMAGE_NUM = 1;
const MAX_IMAGE_NUM = 8;
const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
const MAX_WAIT_TIMEOUT_MS = 175_000;
const MIN_WAIT_TIMEOUT_MS = 1000;
const WAIT_TIMEOUT_BUFFER_MS = 5000;
const WAIT_POLL_INTERVAL_MS = 3000;
const MAX_GENERATION_TOPIC_TITLE_LENGTH = 100;
/** Bounds the user request a model may echo back; the manifest asks for at most 200 characters. */
const MAX_USER_REQUEST_LENGTH = 500;

export interface GenerateImageRuntimeContext {
  executionTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface ImageGenerationRuntimeService {
  createGenerationTopic: (type: 'image', title: string) => Promise<string>;
  createImage: (
    payload: ImageGenerationCreateImagePayload,
  ) => Promise<ImageGenerationCreateImageResult>;
  getGenerationStatus: (
    params: GetImageGenerationStatusParams,
  ) => Promise<GetImageGenerationStatusState>;
  /**
   * Returns true when `(provider, model)` names a server-routed virtual image model that the
   * backend resolves dynamically on `createImage` rather than matching a concrete enabled card.
   */
  isServerRoutedModel?: (params: { model: string; provider?: string }) => boolean;
  listImageModels: (
    params: Required<Pick<ListImageModelsParams, 'limit'>> &
      Pick<ListImageModelsParams, 'provider'>,
  ) => Promise<ListImageModelsState>;
  /**
   * Whether terminal account/workspace failures should return `stop: true` so
   * the runtime ends without a follow-up LLM step. Defaults to `true` for
   * client-side execution; server runtimes gate this on the caller's
   * `image_tool_error_card` stream feature so older released clients keep their
   * follow-up recovery card.
   */
  stopOnTerminalAccountError?: boolean;
}

const clampInteger = (value: number | undefined, fallback: number, max: number) => {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value as number)));
};

const formatErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : fallback;

/**
 * The bare quota code (`storage_block:upgrade_required`) reads like a model
 * restriction, so models retried it with one image model after another.
 */
const formatStartFailedContent = (message: string) => {
  const block = parseStorageBlock(message);
  if (!block) return message;

  return `The user's LobeHub file storage accepts no new files (storage_block:${block.reason}), so a generated image cannot be saved. This applies to every image model: do not retry with another one. ${block.advice}`;
};

const formatGenerationTopicTitle = (prompt: string) =>
  prompt.replaceAll(/\s+/g, ' ').trim().slice(0, MAX_GENERATION_TOPIC_TITLE_LENGTH);

const errorOutput = (
  type: string,
  message: string,
  state?: Record<string, unknown>,
): BuiltinServerRuntimeOutput => ({
  content: message,
  error: { message, type },
  state,
  success: false,
});

const formatModelList = (state: ListImageModelsState) => {
  if (state.totalModels === 0) {
    return 'No available image generation models were found.';
  }

  const lines = [`Available image generation models (${state.totalModels}):`];

  for (const provider of state.providers) {
    if (provider.models.length === 0) continue;

    lines.push(`\n${provider.name || provider.id} (${provider.id})`);
    for (const model of provider.models) {
      const displayName =
        model.displayName && model.displayName !== model.id ? ` — ${model.displayName}` : '';
      const description = model.description?.replaceAll(/\s+/g, ' ').trim() || 'Not provided.';
      const parameterKeys = model.parameters ? Object.keys(model.parameters) : [];
      const parameterHint =
        parameterKeys.length > 0 ? `; parameters: ${parameterKeys.join(', ')}` : '';
      lines.push(`- ${model.id}${displayName}${parameterHint}`);
      lines.push(`  Description: ${description}`);
    }
  }

  lines.push(
    '\nCall getImageModelParameters with provider and model before passing model-specific parameters.',
  );

  return lines.join('\n');
};

const formatParameterDetails = (state: GetImageModelParametersState) => {
  if (!state.parameters) {
    return `No parameter schema is available for ${state.provider}/${state.model}. Use prompt only unless the provider documentation says otherwise.`;
  }

  return [
    `Complete parameter schema for ${state.provider}/${state.model}:`,
    JSON.stringify(state.parameters, null, 2),
  ].join('\n');
};

const asyncTaskErrorMessage = (error: AsyncTaskError | null | undefined) => {
  if (!error) return 'Image generation failed.';
  const body = error.body;
  if (typeof body === 'string') return body;
  return body.detail || error.name || 'Image generation failed.';
};

const getAssetUrl = (state: GetImageGenerationStatusState) => {
  const asset = state.generation?.asset;
  return asset?.url || asset?.thumbnailUrl || asset?.originalUrl;
};

const getTaskAssetUrl = (task: GeneratedImageTask) =>
  task.asset?.url || task.asset?.thumbnailUrl || task.asset?.originalUrl;

/**
 * Layer URLs of a layer decomposition, bottom (background) to top, so the agent can reuse
 * individual layers; the main image URL is their composite.
 */
const formatLayerLines = (asset: GeneratedImageTask['asset'], label: string) => {
  const layers = asset && 'layers' in asset ? asset.layers : undefined;
  if (!layers?.length) return [];

  return [
    `${label} layers, bottom (background) to top:`,
    ...layers.map((layer, index) => `  - layer ${index}: ${layer.url}`),
  ];
};

/**
 * Account- and workspace-level billing/freeze errors that no follow-up LLM turn can resolve.
 * Stopping the agent loop right after the tool renders its recovery card prevents a second
 * LLM step from failing with the same billing/freeze error and stacking a duplicate card.
 */
const TERMINAL_IMAGE_ACCOUNT_ERROR_TYPES = new Set<string>([
  AsyncTaskErrorType.FreePlanLimit,
  AsyncTaskErrorType.SubscriptionPlanLimit,
  AsyncTaskErrorType.WorkspaceFrozenByAdmin,
  AsyncTaskErrorType.WorkspaceFrozenByRiskControl,
]);

const isTerminalAccountError = (error: AsyncTaskError | null | undefined): boolean =>
  Boolean(error?.name && TERMINAL_IMAGE_ACCOUNT_ERROR_TYPES.has(error.name));

const isTerminalStatus = (status: AsyncTaskStatus) =>
  status === AsyncTaskStatus.Success || status === AsyncTaskStatus.Error;

const resolveWaitTimeoutMs = (waitTimeoutMs: number | undefined, executionTimeoutMs?: number) => {
  const requested =
    typeof waitTimeoutMs === 'number' && Number.isFinite(waitTimeoutMs) && waitTimeoutMs > 0
      ? Math.trunc(waitTimeoutMs)
      : DEFAULT_WAIT_TIMEOUT_MS;
  const runtimeBudget =
    typeof executionTimeoutMs === 'number' && Number.isFinite(executionTimeoutMs)
      ? Math.max(MIN_WAIT_TIMEOUT_MS, Math.trunc(executionTimeoutMs) - WAIT_TIMEOUT_BUFFER_MS)
      : MAX_WAIT_TIMEOUT_MS;

  return Math.min(
    Math.max(requested, MIN_WAIT_TIMEOUT_MS),
    Math.min(runtimeBudget, MAX_WAIT_TIMEOUT_MS),
  );
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (ms <= 0) {
      resolve();
      return;
    }

    if (signal?.aborted) {
      reject(new Error('Image generation wait was aborted.'));
      return;
    }

    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timeout);
      reject(new Error('Image generation wait was aborted.'));
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });

const formatStatusContent = (state: GetImageGenerationStatusState) => {
  if (state.status === 'success') {
    const url = getAssetUrl(state);
    return [
      `Image generation ${state.generationId} succeeded.`,
      url ? `Image URL: ${url}` : undefined,
      ...formatLayerLines(state.generation?.asset, 'Image'),
    ]
      .filter((line): line is string => Boolean(line))
      .join('\n');
  }

  if (state.status === 'error') {
    return `Image generation ${state.generationId} failed: ${asyncTaskErrorMessage(state.error)}`;
  }

  return `Image generation ${state.generationId} is ${state.status}. Check again later with getImageGenerationStatus.`;
};

const formatGenerationLines = (
  generations: GeneratedImageTask[],
  options: { includeImageUrl?: boolean } = {},
) =>
  generations.map((item, index) => {
    const url = getTaskAssetUrl(item);
    const status = item.status ? `, status=${item.status}` : '';
    const error =
      item.status === AsyncTaskStatus.Error ? `, error=${asyncTaskErrorMessage(item.error)}` : '';
    const suffix =
      url && options.includeImageUrl !== false
        ? `, imageUrl=${url}`
        : `, asyncTaskId=${item.asyncTaskId}${error}`;

    return `${index + 1}. generationId=${item.generationId}${status}${suffix}`;
  });

const formatMarkdownImageLines = (generations: GeneratedImageTask[]) =>
  generations
    .map((item, index) => {
      const url = getTaskAssetUrl(item);
      return url ? `![Generated image ${index + 1}](${url})` : undefined;
    })
    .filter((line): line is string => Boolean(line));

const formatStartedContent = (state: GenerateImageState) =>
  [
    `Image generation started with ${state.provider}/${state.model}.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    'Generations:',
    ...formatGenerationLines(state.generations),
    'Use getImageGenerationStatus for each generation until status is success or error.',
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const formatCompletedContent = (state: GenerateImageState) =>
  [
    `Image generation completed with ${state.provider}/${state.model}.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    'Images:',
    ...formatGenerationLines(state.generations, { includeImageUrl: false }),
    ...state.generations.flatMap((item, index) =>
      formatLayerLines(item.asset, `Image ${index + 1}`),
    ),
    'Markdown image tags for the final response. Copy them exactly; do not rewrite the URLs:',
    ...formatMarkdownImageLines(state.generations),
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const formatFailedContent = (state: GenerateImageState) =>
  [
    `Image generation finished with errors using ${state.provider}/${state.model}.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    'Results:',
    ...formatGenerationLines(state.generations, { includeImageUrl: false }),
    ...formatMarkdownImageLines(state.generations),
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const formatTimedOutContent = (state: GenerateImageState, waitTimeoutMs: number) =>
  [
    `Image generation started with ${state.provider}/${state.model} and is still processing after ${waitTimeoutMs}ms.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    'Current generations:',
    ...formatGenerationLines(state.generations),
    'Use getImageGenerationStatus later only for generations that are not success or error.',
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const formatWaitFailedContent = (state: GenerateImageState, message: string) =>
  [
    `Image generation started with ${state.provider}/${state.model}, but the latest status could not be checked.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    'Generations:',
    ...formatGenerationLines(state.generations),
    `Status check error: ${message}`,
    'Use getImageGenerationStatus later for each generation until status is success or error.',
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const normalizeReferenceUrls = ({
  imageUrl,
  imageUrls,
  parameters,
}: GenerateImageParams): { imageUrl?: null | string; imageUrls?: string[] } => {
  const normalized: { imageUrl?: null | string; imageUrls?: string[] } = {};

  if (imageUrl === null || (typeof imageUrl === 'string' && imageUrl.trim())) {
    normalized.imageUrl = typeof imageUrl === 'string' ? imageUrl.trim() : imageUrl;
  } else if (typeof parameters?.imageUrl === 'string' && parameters.imageUrl.trim()) {
    normalized.imageUrl = parameters.imageUrl.trim();
  }

  const urlList =
    imageUrls && imageUrls.length > 0
      ? imageUrls
      : Array.isArray(parameters?.imageUrls)
        ? parameters.imageUrls
        : [];

  const normalizedUrls = urlList
    .filter((url): url is string => typeof url === 'string' && !!url.trim())
    .map((url) => url.trim());
  if (normalizedUrls.length > 0) normalized.imageUrls = normalizedUrls;

  return normalized;
};

export class ImageGenerationExecutionRuntime {
  private service: ImageGenerationRuntimeService;

  constructor(service: ImageGenerationRuntimeService) {
    this.service = service;
  }

  async listImageModels(args: ListImageModelsParams = {}): Promise<BuiltinServerRuntimeOutput> {
    try {
      const provider = args.provider?.trim() || undefined;
      const limit = clampInteger(args.limit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
      const state = await this.service.listImageModels({ limit, provider });

      return {
        content: formatModelList(state),
        state,
        success: true,
      };
    } catch (error) {
      const message = formatErrorMessage(error, 'Failed to list image models');
      return errorOutput('ListImageModelsFailed', message);
    }
  }

  async getImageModelParameters(
    args: GetImageModelParametersParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    const provider = args.provider?.trim();
    const model = args.model?.trim();

    if (!provider || !model) {
      return errorOutput('InvalidToolArguments', '`provider` and `model` are required.');
    }

    try {
      const list = await this.service.listImageModels({
        limit: MAX_PARAMETER_LOOKUP_LIMIT,
        provider,
      });
      const modelItem = list.providers
        .flatMap((item) => item.models)
        .find((item) => item.id === model);

      if (!modelItem) {
        return errorOutput('ImageModelNotFound', `Image model not found: ${provider}/${model}`);
      }

      const state: GetImageModelParametersState = {
        displayName: modelItem.displayName,
        model,
        parameters: modelItem.parameters,
        provider,
        ...(modelItem.parameters && {
          // Custom model cards may omit `prompt`, which the defaults schema requires.
          defaultValues: extractDefaultValues({
            ...modelItem.parameters,
            prompt: modelItem.parameters.prompt ?? { default: '' },
          }),
        }),
      };

      return {
        content: formatParameterDetails(state),
        state,
        success: true,
      };
    } catch (error) {
      const message = formatErrorMessage(error, 'Failed to get image model parameters');
      return errorOutput('GetImageModelParametersFailed', message);
    }
  }

  private async resolveImageModel(
    provider?: string,
    model?: string,
  ): Promise<{
    fallbackModel: string;
    fallbackProvider: string;
    model?: string;
    provider?: string;
  }> {
    const state = await this.service.listImageModels({
      limit: MAX_PARAMETER_LOOKUP_LIMIT,
      provider,
    });

    if (model) {
      const matchedProvider = state.providers.find(
        (item) =>
          (!provider || item.id === provider) &&
          item.models.some((candidate) => candidate.id === model),
      );

      if (matchedProvider) {
        return {
          fallbackModel: model,
          fallbackProvider: matchedProvider.id,
          model,
          provider: matchedProvider.id,
        };
      }

      if (this.service.isServerRoutedModel?.({ model, provider })) {
        const targetProvider = provider
          ? state.providers.find((item) => item.id === provider)
          : state.providers.find((item) => item.models.length > 0);
        const firstModel = targetProvider?.models[0];
        if (targetProvider && firstModel) {
          return {
            fallbackModel: firstModel.id,
            fallbackProvider: targetProvider.id,
            model,
            provider,
          };
        }
      }
    } else {
      for (const providerItem of state.providers) {
        const firstModel = providerItem.models[0];
        if (firstModel) {
          // Defer default model selection to the server (`imageRouter.createImage`)
          // while preserving the first enabled model as fallback display metadata.
          return {
            fallbackModel: firstModel.id,
            fallbackProvider: providerItem.id,
            model,
            provider,
          };
        }
      }
    }

    const requestedSelection = [provider, model].filter(Boolean).join('/');
    throw new Error(
      requestedSelection
        ? `No enabled image generation model matched ${requestedSelection}.`
        : 'No enabled image generation model is available.',
    );
  }

  private async waitForGenerations(
    generations: GeneratedImageTask[],
    waitTimeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ generations: GeneratedImageTask[]; timedOut: boolean }> {
    const deadline = Date.now() + waitTimeoutMs;
    let current = generations;

    while (true) {
      const statuses = await Promise.all(
        current.map((item) =>
          this.service.getGenerationStatus({
            asyncTaskId: item.asyncTaskId,
            generationId: item.generationId,
          }),
        ),
      );

      current = current.map((item, index) => {
        const state = statuses[index]!;

        return {
          ...item,
          asset: state.generation?.asset ?? item.asset,
          error: state.error,
          status: state.status,
        };
      });

      if (statuses.every((item) => isTerminalStatus(item.status))) {
        return { generations: current, timedOut: false };
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return { generations: current, timedOut: true };
      }

      await sleep(Math.min(WAIT_POLL_INTERVAL_MS, remainingMs), signal);
    }
  }

  async generateImage(
    args: GenerateImageParams,
    context: GenerateImageRuntimeContext = {},
  ): Promise<BuiltinServerRuntimeOutput> {
    const prompt = args.prompt?.trim();
    const userRequest = args.userRequest?.trim().slice(0, MAX_USER_REQUEST_LENGTH) || undefined;
    if (!prompt) {
      return errorOutput('InvalidToolArguments', '`prompt` is required.');
    }

    const imageNum = clampInteger(args.imageNum, DEFAULT_IMAGE_NUM, MAX_IMAGE_NUM);
    if (typeof args.imageNum === 'number' && args.imageNum !== imageNum) {
      return errorOutput(
        'InvalidToolArguments',
        `imageNum must be an integer between 1 and ${MAX_IMAGE_NUM}.`,
      );
    }

    let selection: {
      fallbackModel: string;
      fallbackProvider: string;
      model?: string;
      provider?: string;
    };
    try {
      selection = await this.resolveImageModel(
        args.provider?.trim() || undefined,
        args.model?.trim() || undefined,
      );
    } catch (error) {
      const message = formatErrorMessage(error, 'Failed to resolve an image generation model');
      return errorOutput('ImageModelNotFound', message);
    }

    const {
      fallbackModel,
      fallbackProvider,
      model: requestedModel,
      provider: requestedProvider,
    } = selection;
    const waitUntilComplete = args.waitUntilComplete !== false;
    const referenceUrls = normalizeReferenceUrls(args);
    const params = {
      ...args.parameters,
      ...referenceUrls,
      prompt,
    } as RuntimeImageGenParams & Record<string, unknown>;

    try {
      const generationTopicId = await this.service.createGenerationTopic(
        'image',
        formatGenerationTopicTitle(userRequest || prompt),
      );
      const result = await this.service.createImage({
        generationTopicId,
        imageNum,
        model: requestedModel,
        params,
        provider: requestedProvider,
        ...(userRequest && { userRequest }),
      });

      const resolvedModel = result.data?.batch?.model ?? requestedModel ?? fallbackModel;
      const resolvedProvider =
        result.data?.batch?.provider ?? requestedProvider ?? fallbackProvider;

      if (!result.success || !result.data?.generations?.length) {
        return errorOutput('GenerateImageFailed', 'Image generation did not return task ids.', {
          generationTopicId,
          model: resolvedModel,
          provider: resolvedProvider,
        });
      }

      if (result.data.generations.some((item) => !item.id || !item.asyncTaskId)) {
        return errorOutput(
          'GenerateImageFailed',
          'Image generation did not return generation or async task ids.',
          {
            generationTopicId,
            model: resolvedModel,
            provider: resolvedProvider,
          },
        );
      }

      const generations = result.data.generations.map((item) => ({
        asyncTaskId: item.asyncTaskId ?? '',
        generationId: item.id ?? '',
      }));

      const state: GenerateImageState = {
        batchId: result.data.batch?.id,
        generationTopicId,
        generations,
        imageNum,
        model: resolvedModel,
        prompt,
        provider: resolvedProvider,
        waitUntilComplete,
      };

      if (!waitUntilComplete) {
        return {
          content: formatStartedContent(state),
          state,
          success: true,
        };
      }

      const waitTimeoutMs = resolveWaitTimeoutMs(args.waitTimeoutMs, context.executionTimeoutMs);
      let waitResult: { generations: GeneratedImageTask[]; timedOut: boolean };
      try {
        waitResult = await this.waitForGenerations(generations, waitTimeoutMs, context.signal);
      } catch (error) {
        if (context.signal?.aborted) throw error;

        const message = formatErrorMessage(error, 'Failed to wait for image generation status');
        const waitFailedState: GenerateImageState = {
          ...state,
          waitError: message,
        };

        return {
          content: formatWaitFailedContent(waitFailedState, message),
          state: waitFailedState,
          success: true,
        };
      }

      const waitedState: GenerateImageState = {
        ...state,
        generations: waitResult.generations,
        waitTimedOut: waitResult.timedOut,
      };

      if (waitResult.timedOut) {
        return {
          content: formatTimedOutContent(waitedState, waitTimeoutMs),
          state: waitedState,
          success: true,
        };
      }

      if (waitResult.generations.some((item) => item.status === AsyncTaskStatus.Error)) {
        const message = 'One or more image generations failed.';
        const stop =
          (this.service.stopOnTerminalAccountError ?? true) &&
          waitResult.generations.some(
            (item) => item.status === AsyncTaskStatus.Error && isTerminalAccountError(item.error),
          );
        return {
          content: formatFailedContent(waitedState),
          error: { message, type: 'ImageGenerationFailed' },
          state: waitedState,
          ...(stop && { stop: true }),
          success: false,
        };
      }

      return {
        content: formatCompletedContent(waitedState),
        state: waitedState,
        success: true,
      };
    } catch (error) {
      if (context.signal?.aborted) throw error;

      const message = formatErrorMessage(error, 'Failed to start image generation');
      return {
        ...errorOutput('GenerateImageFailed', message, {
          model: requestedModel ?? fallbackModel,
          provider: requestedProvider ?? fallbackProvider,
        }),
        // Advice to the model. The card reads `error` and has its own words for the user.
        content: formatStartFailedContent(message),
      };
    }
  }

  async getImageGenerationStatus(
    args: GetImageGenerationStatusParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    const generationId = args.generationId?.trim();
    const asyncTaskId = args.asyncTaskId?.trim();

    if (!generationId || !asyncTaskId) {
      return errorOutput('InvalidToolArguments', '`generationId` and `asyncTaskId` are required.');
    }

    try {
      const state = await this.service.getGenerationStatus({ asyncTaskId, generationId });
      const content = formatStatusContent(state);

      if (state.status === 'error') {
        const stop =
          (this.service.stopOnTerminalAccountError ?? true) && isTerminalAccountError(state.error);
        return {
          content,
          error: { message: asyncTaskErrorMessage(state.error), type: 'ImageGenerationFailed' },
          state,
          ...(stop && { stop: true }),
          success: false,
        };
      }

      return {
        content,
        state,
        success: true,
      };
    } catch (error) {
      const message = formatErrorMessage(error, 'Failed to get image generation status');
      return errorOutput('GetImageGenerationStatusFailed', message, { asyncTaskId, generationId });
    }
  }
}
