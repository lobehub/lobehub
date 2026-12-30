import {
  type AsyncTaskError,
  AsyncTaskStatus,
  type BuiltinServerRuntimeOutput,
} from '@lobechat/types';
import type { RuntimeVideoGenParams, VideoModelParamsSchema } from 'model-bank';
import { extractVideoDefaultValues } from 'model-bank';

import type {
  GeneratedVideoTask,
  GenerateVideoParams,
  GenerateVideoState,
  GetVideoGenerationStatusParams,
  GetVideoGenerationStatusState,
  GetVideoModelParametersParams,
  GetVideoModelParametersState,
  ListVideoModelsParams,
  ListVideoModelsState,
  VideoGenerationCreateVideoPayload,
  VideoGenerationCreateVideoResult,
  VideoGenerationModelLatency,
  VideoGenerationModelRef,
  VideoGenerationModelSummary,
} from '../types';
import { normalizeVideoParameters, parseVideoParameters } from './normalizeParameters';

const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 50;
const MAX_PARAMETER_LOOKUP_LIMIT = 200;
const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
const MAX_WAIT_TIMEOUT_MS = 175_000;
const MIN_WAIT_TIMEOUT_MS = 1000;
const WAIT_TIMEOUT_BUFFER_MS = 5000;
const WAIT_POLL_INTERVAL_MS = 3000;
const MAX_GENERATION_TOPIC_TITLE_LENGTH = 100;
/** Bounds the user request a model may echo back; the manifest asks for at most 200 characters. */
const MAX_USER_REQUEST_LENGTH = 500;
const MAX_ESTIMATED_DURATION_MS = 600_000;

export interface GenerateVideoRuntimeContext {
  executionTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface VideoGenerationRuntimeService {
  createGenerationTopic: (type: 'video', title: string) => Promise<string>;
  createVideo: (
    payload: VideoGenerationCreateVideoPayload,
  ) => Promise<VideoGenerationCreateVideoResult>;
  getGenerationStatus: (
    params: GetVideoGenerationStatusParams,
  ) => Promise<GetVideoGenerationStatusState>;
  getVideoModelLatencies: (
    models: VideoGenerationModelRef[],
  ) => Promise<VideoGenerationModelLatency[]>;
  listVideoModels: (
    params: Required<Pick<ListVideoModelsParams, 'limit'>> &
      Pick<ListVideoModelsParams, 'provider'>,
  ) => Promise<ListVideoModelsState>;
}

const clampInteger = (value: number | undefined, fallback: number, max: number) => {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value as number)));
};

const normalizeEstimatedDurationMs = (value: number | null | undefined) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.min(MAX_ESTIMATED_DURATION_MS, Math.max(1000, Math.trunc(value)));
};

const getModelLatencyKey = ({ model, provider }: VideoGenerationModelRef) =>
  `${provider}\0${model}`;

const formatErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : fallback;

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

const formatModelPricing = (model: VideoGenerationModelSummary) => {
  const details = {
    ...(typeof model.pricePerVideo === 'number'
      ? { exactPricePerVideoUsd: model.pricePerVideo }
      : {}),
    ...(typeof model.approximatePricePerVideo === 'number'
      ? { approximatePricePerVideoUsd: model.approximatePricePerVideo }
      : {}),
    ...(model.pricing ? { detailedPricing: model.pricing } : {}),
  };

  return Object.keys(details).length > 0
    ? `; pricing: ${JSON.stringify(details)}`
    : '; pricing: unavailable';
};

const formatModelList = (state: ListVideoModelsState) => {
  if (state.totalModels === 0) {
    return 'No available video generation models were found.';
  }

  const lines = [`Available video generation models (${state.totalModels}):`];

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
      const latencyHint =
        typeof model.avgLatencyMs === 'number'
          ? `; avgLatencyMs: ${model.avgLatencyMs}`
          : '; avgLatencyMs: unavailable';
      lines.push(
        `- ${model.id}${displayName}${parameterHint}${latencyHint}${formatModelPricing(model)}`,
      );
      lines.push(`  Description: ${description}`);
    }
  }

  lines.push(
    '\nCall getVideoModelParameters with provider and model before passing model-specific parameters.',
  );

  return lines.join('\n');
};

const formatParameterDetails = (state: GetVideoModelParametersState) => {
  const latencyLine =
    typeof state.avgLatencyMs === 'number'
      ? `Recent average end-to-end generation latency: ${state.avgLatencyMs}ms. Copy this value to generateVideo.estimatedDurationMs.`
      : 'Recent average end-to-end generation latency is unavailable.';

  if (!state.parameters) {
    return [
      `No parameter schema is available for ${state.provider}/${state.model}. Use prompt only unless the provider documentation says otherwise.`,
      latencyLine,
    ].join('\n');
  }

  return [
    `Complete parameter schema for ${state.provider}/${state.model}:`,
    latencyLine,
    JSON.stringify(state.parameters, null, 2),
  ].join('\n');
};

const asyncTaskErrorMessage = (error: AsyncTaskError | null | undefined) => {
  if (!error) return 'Video generation failed.';
  const body = error.body;
  if (typeof body === 'string') return body;
  return body.detail || error.name || 'Video generation failed.';
};

const getAssetUrl = (state: GetVideoGenerationStatusState) => {
  const asset = state.generation?.asset;
  return asset?.url || asset?.originalUrl;
};

const getTaskAssetUrl = (task: GeneratedVideoTask) => task.asset?.url || task.asset?.originalUrl;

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
      reject(new Error('Video generation wait was aborted.'));
      return;
    }

    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timeout);
      reject(new Error('Video generation wait was aborted.'));
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });

const formatStatusContent = (state: GetVideoGenerationStatusState) => {
  if (state.status === AsyncTaskStatus.Success) {
    const url = getAssetUrl(state);
    return url
      ? `Video generation ${state.generationId} succeeded.\nVideo URL: ${url}\nMarkdown video link: [Generated video](${url})`
      : `Video generation ${state.generationId} succeeded.`;
  }

  if (state.status === AsyncTaskStatus.Error) {
    return `Video generation ${state.generationId} failed: ${asyncTaskErrorMessage(state.error)}`;
  }

  return `Video generation ${state.generationId} is ${state.status}. Check again later with getVideoGenerationStatus.`;
};

const formatTaskLine = (task: GeneratedVideoTask) => {
  const url = getTaskAssetUrl(task);
  const status = task.status ? `, status=${task.status}` : '';
  const error =
    task.status === AsyncTaskStatus.Error ? `, error=${asyncTaskErrorMessage(task.error)}` : '';
  const suffix = url ? `, videoUrl=${url}` : `, asyncTaskId=${task.asyncTaskId}${error}`;

  return `generationId=${task.generationId}${status}${suffix}`;
};

const formatStartedContent = (state: GenerateVideoState) =>
  [
    `Video generation started with ${state.provider}/${state.model}.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    formatTaskLine(state.generation),
    'Use getVideoGenerationStatus until status is success or error.',
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const formatCompletedContent = (state: GenerateVideoState) => {
  const url = getTaskAssetUrl(state.generation);

  return [
    `Video generation completed with ${state.provider}/${state.model}.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    formatTaskLine(state.generation),
    url
      ? 'Markdown video link for the final response. Copy it exactly; do not rewrite the URL:'
      : undefined,
    url ? `[Generated video](${url})` : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');
};

const formatFailedContent = (state: GenerateVideoState) =>
  [
    `Video generation failed using ${state.provider}/${state.model}.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    formatTaskLine(state.generation),
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const formatTimedOutContent = (state: GenerateVideoState, waitTimeoutMs: number) =>
  [
    `Video generation started with ${state.provider}/${state.model} and is still processing after ${waitTimeoutMs}ms.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    formatTaskLine(state.generation),
    'Use getVideoGenerationStatus later until status is success or error.',
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const formatWaitFailedContent = (state: GenerateVideoState, message: string) =>
  [
    `Video generation started with ${state.provider}/${state.model}, but the latest status could not be checked.`,
    state.batchId ? `Batch ID: ${state.batchId}` : undefined,
    formatTaskLine(state.generation),
    `Status check error: ${message}`,
    'Use getVideoGenerationStatus later until status is success or error.',
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

const normalizeReferenceUrls = ({
  endImageUrl,
  imageUrl,
  imageUrls,
  parameters,
}: GenerateVideoParams): {
  endImageUrl?: null | string;
  imageUrl?: null | string;
  imageUrls?: string[];
} => {
  const normalized: {
    endImageUrl?: null | string;
    imageUrl?: null | string;
    imageUrls?: string[];
  } = {};

  const firstFrame = imageUrl === undefined ? parameters?.imageUrl : imageUrl;
  if (firstFrame === null || (typeof firstFrame === 'string' && firstFrame.trim())) {
    normalized.imageUrl = typeof firstFrame === 'string' ? firstFrame.trim() : firstFrame;
  }

  const finalFrame = endImageUrl === undefined ? parameters?.endImageUrl : endImageUrl;
  if (finalFrame === null || (typeof finalFrame === 'string' && finalFrame.trim())) {
    normalized.endImageUrl = typeof finalFrame === 'string' ? finalFrame.trim() : finalFrame;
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

export class VideoGenerationExecutionRuntime {
  private service: VideoGenerationRuntimeService;

  constructor(service: VideoGenerationRuntimeService) {
    this.service = service;
  }

  private async getVideoModelLatencyMap(
    models: VideoGenerationModelRef[],
  ): Promise<Map<string, null | number>> {
    if (models.length === 0) return new Map();

    try {
      const latencies = await this.service.getVideoModelLatencies(models);
      return new Map(
        latencies.map((item) => [getModelLatencyKey(item), item.avgLatencyMs] as const),
      );
    } catch (error) {
      console.error(
        'Failed to load video model latencies for %s:',
        models.map(({ model, provider }) => `${provider}/${model}`).join(', '),
        error,
      );
      return new Map();
    }
  }

  async listVideoModels(args: ListVideoModelsParams = {}): Promise<BuiltinServerRuntimeOutput> {
    try {
      const provider = args.provider?.trim() || undefined;
      const limit = clampInteger(args.limit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
      const modelState = await this.service.listVideoModels({ limit, provider });
      const latencyMap = await this.getVideoModelLatencyMap(
        modelState.providers.flatMap((providerItem) =>
          providerItem.models.map((model) => ({
            model: model.id,
            provider: providerItem.id,
          })),
        ),
      );
      const state: ListVideoModelsState = {
        ...modelState,
        providers: modelState.providers.map((providerItem) => ({
          ...providerItem,
          models: providerItem.models.map((model) => ({
            ...model,
            avgLatencyMs:
              latencyMap.get(getModelLatencyKey({ model: model.id, provider: providerItem.id })) ??
              model.avgLatencyMs ??
              null,
          })),
        })),
      };

      return {
        content: formatModelList(state),
        state,
        success: true,
      };
    } catch (error) {
      const message = formatErrorMessage(error, 'Failed to list video models');
      return errorOutput('ListVideoModelsFailed', message);
    }
  }

  async getVideoModelParameters(
    args: GetVideoModelParametersParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    const provider = args.provider?.trim();
    const model = args.model?.trim();

    if (!provider || !model) {
      return errorOutput('InvalidToolArguments', '`provider` and `model` are required.');
    }

    try {
      const list = await this.service.listVideoModels({
        limit: MAX_PARAMETER_LOOKUP_LIMIT,
        provider,
      });
      const modelItem = list.providers
        .flatMap((item) => item.models)
        .find((item) => item.id === model);

      if (!modelItem) {
        return errorOutput('VideoModelNotFound', `Video model not found: ${provider}/${model}`);
      }

      const latencyMap = await this.getVideoModelLatencyMap([{ model, provider }]);
      const state: GetVideoModelParametersState = {
        avgLatencyMs:
          latencyMap.get(getModelLatencyKey({ model, provider })) ?? modelItem.avgLatencyMs ?? null,
        displayName: modelItem.displayName,
        model,
        parameters: modelItem.parameters,
        provider,
        ...(modelItem.parameters && {
          // Custom model cards may omit `prompt`, which the defaults schema requires.
          defaultValues: extractVideoDefaultValues({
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
      const message = formatErrorMessage(error, 'Failed to get video model parameters');
      return errorOutput('GetVideoModelParametersFailed', message);
    }
  }

  private async resolveVideoModel(
    provider?: string,
    model?: string,
  ): Promise<{ model: string; parameters?: VideoModelParamsSchema; provider: string }> {
    const state = await this.service.listVideoModels({
      limit: MAX_PARAMETER_LOOKUP_LIMIT,
      provider,
    });

    if (model) {
      for (const providerItem of state.providers) {
        if (provider && providerItem.id !== provider) continue;

        const matchedModel = providerItem.models.find((candidate) => candidate.id === model);
        if (matchedModel) {
          return { model, parameters: matchedModel.parameters, provider: providerItem.id };
        }
      }
    } else {
      for (const providerItem of state.providers) {
        const firstModel = providerItem.models[0];
        if (firstModel) {
          return {
            model: firstModel.id,
            parameters: firstModel.parameters,
            provider: providerItem.id,
          };
        }
      }
    }

    const requestedSelection = [provider, model].filter(Boolean).join('/');
    throw new Error(
      requestedSelection
        ? `No enabled video generation model matched ${requestedSelection}.`
        : 'No enabled video generation model is available.',
    );
  }

  private async waitForGeneration(
    generation: GeneratedVideoTask,
    waitTimeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ generation: GeneratedVideoTask; timedOut: boolean }> {
    const deadline = Date.now() + waitTimeoutMs;
    let current = generation;

    while (true) {
      const status = await this.service.getGenerationStatus({
        asyncTaskId: current.asyncTaskId,
        generationId: current.generationId,
      });
      current = {
        ...current,
        asset: status.generation?.asset ?? current.asset,
        error: status.error,
        status: status.status,
      };

      if (isTerminalStatus(status.status)) {
        return { generation: current, timedOut: false };
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return { generation: current, timedOut: true };
      }

      await sleep(Math.min(WAIT_POLL_INTERVAL_MS, remainingMs), signal);
    }
  }

  /**
   * Read the freshly created task once. Returns the task when it is already in a terminal
   * error, so no-wait callers do not report a rejected pre-charge as a started generation.
   * Returns undefined when the task is still running or the status cannot be read — the run
   * did start, so the caller keeps reporting it as started instead of inventing a failure.
   */
  private async readFailedTask(task: GeneratedVideoTask): Promise<GeneratedVideoTask | undefined> {
    try {
      const status = await this.service.getGenerationStatus({
        asyncTaskId: task.asyncTaskId,
        generationId: task.generationId,
      });
      if (status.status !== AsyncTaskStatus.Error) return undefined;

      return {
        ...task,
        asset: status.generation?.asset ?? task.asset,
        error: status.error,
        status: status.status,
      };
    } catch {
      return undefined;
    }
  }

  async generateVideo(
    args: GenerateVideoParams,
    context: GenerateVideoRuntimeContext = {},
  ): Promise<BuiltinServerRuntimeOutput> {
    const prompt = args.prompt?.trim();
    const userRequest = args.userRequest?.trim().slice(0, MAX_USER_REQUEST_LENGTH) || undefined;
    if (!prompt) {
      return errorOutput('InvalidToolArguments', '`prompt` is required.');
    }

    const parsedParameters = parseVideoParameters(args.parameters);
    if (parsedParameters.error !== undefined) {
      return errorOutput('InvalidToolArguments', parsedParameters.error);
    }

    const referenceUrls = normalizeReferenceUrls({
      ...args,
      parameters: parsedParameters.parameters,
    });
    if (referenceUrls.endImageUrl && !referenceUrls.imageUrl) {
      return errorOutput(
        'InvalidToolArguments',
        '`endImageUrl` requires `imageUrl` to provide the first frame.',
      );
    }

    let selection: { model: string; parameters?: VideoModelParamsSchema; provider: string };
    try {
      selection = await this.resolveVideoModel(args.provider?.trim(), args.model?.trim());
    } catch (error) {
      const message = formatErrorMessage(error, 'Failed to resolve a video generation model');
      return errorOutput('VideoModelNotFound', message);
    }

    const { model, provider } = selection;
    const generationParameters = normalizeVideoParameters({
      args,
      parameters: parsedParameters.parameters,
      schema: selection.parameters,
    });
    if (generationParameters.error !== undefined) {
      return errorOutput(
        'InvalidToolArguments',
        `Invalid parameters for ${provider}/${model}: ${generationParameters.error}`,
        { model, provider },
      );
    }

    const waitUntilComplete = args.waitUntilComplete !== false;
    const requestedEstimatedDurationMs = normalizeEstimatedDurationMs(args.estimatedDurationMs);
    const latencyMap = requestedEstimatedDurationMs
      ? undefined
      : await this.getVideoModelLatencyMap([{ model, provider }]);
    const estimatedDurationMs =
      requestedEstimatedDurationMs ??
      normalizeEstimatedDurationMs(latencyMap?.get(getModelLatencyKey({ model, provider })));
    const params = {
      ...generationParameters.parameters,
      ...referenceUrls,
      prompt,
    } as RuntimeVideoGenParams & Record<string, unknown>;

    try {
      const generationTopicId = await this.service.createGenerationTopic(
        'video',
        formatGenerationTopicTitle(userRequest || prompt),
      );
      const result = await this.service.createVideo({
        generationTopicId,
        model,
        params,
        provider,
      });
      const item = result.data?.generations?.[0];

      if (!result.success || !item?.id || !item.asyncTaskId) {
        return errorOutput(
          'GenerateVideoFailed',
          'Video generation did not return generation and async task ids.',
          {
            generationTopicId,
            model,
            provider,
          },
        );
      }

      const state: GenerateVideoState = {
        batchId: result.data?.batch?.id,
        estimatedDurationMs,
        generation: {
          asyncTaskId: item.asyncTaskId,
          generationId: item.id,
        },
        generationTopicId,
        model,
        prompt,
        provider,
        waitUntilComplete,
      };

      if (!waitUntilComplete) {
        // A pre-charge failure (insufficient budget, frozen workspace, …) still inserts the
        // generation and links it to an already errored async task, so the batch no longer
        // tells the two cases apart. Read the task once and report a terminal failure as a
        // failure instead of announcing a generation that never started.
        const failedTask = await this.readFailedTask(state.generation);
        if (failedTask) {
          const failedState: GenerateVideoState = { ...state, generation: failedTask };
          return errorOutput('GenerateVideoFailed', formatFailedContent(failedState), {
            ...failedState,
          });
        }

        return {
          content: formatStartedContent(state),
          state,
          success: true,
        };
      }

      const waitTimeoutMs = resolveWaitTimeoutMs(args.waitTimeoutMs, context.executionTimeoutMs);
      let waitResult: { generation: GeneratedVideoTask; timedOut: boolean };
      try {
        waitResult = await this.waitForGeneration(state.generation, waitTimeoutMs, context.signal);
      } catch (error) {
        if (context.signal?.aborted) throw error;

        const message = formatErrorMessage(error, 'Failed to wait for video generation status');
        const waitFailedState: GenerateVideoState = {
          ...state,
          waitError: message,
        };

        return {
          content: formatWaitFailedContent(waitFailedState, message),
          state: waitFailedState,
          success: true,
        };
      }

      const waitedState: GenerateVideoState = {
        ...state,
        generation: waitResult.generation,
        waitTimedOut: waitResult.timedOut,
      };

      if (waitResult.timedOut) {
        return {
          content: formatTimedOutContent(waitedState, waitTimeoutMs),
          state: waitedState,
          success: true,
        };
      }

      if (waitedState.generation.status === AsyncTaskStatus.Error) {
        return errorOutput('GenerateVideoFailed', formatFailedContent(waitedState), {
          ...waitedState,
        });
      }

      return {
        content: formatCompletedContent(waitedState),
        state: waitedState,
        success: true,
      };
    } catch (error) {
      const message = formatErrorMessage(error, 'Failed to generate video');
      return errorOutput('GenerateVideoFailed', message);
    }
  }

  async getVideoGenerationStatus(
    args: GetVideoGenerationStatusParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    const generationId = args.generationId?.trim();
    const asyncTaskId = args.asyncTaskId?.trim();

    if (!generationId || !asyncTaskId) {
      return errorOutput('InvalidToolArguments', '`generationId` and `asyncTaskId` are required.');
    }

    try {
      const state = await this.service.getGenerationStatus({ asyncTaskId, generationId });
      const success = state.status !== AsyncTaskStatus.Error;

      return {
        content: formatStatusContent(state),
        ...(success
          ? {}
          : {
              error: {
                message: asyncTaskErrorMessage(state.error),
                type: 'VideoGenerationFailed',
              },
            }),
        state,
        success,
      };
    } catch (error) {
      const message = formatErrorMessage(error, 'Failed to get video generation status');
      return errorOutput('GetVideoGenerationStatusFailed', message, {
        asyncTaskId,
        generationId,
      });
    }
  }
}
