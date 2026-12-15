import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '@lobechat/business-const';
import type { GenerateObjectPayload } from '@lobechat/model-runtime';
import {
  applyModelExtendParams,
  getErrorCodeSpec,
  StructuredOutputError,
} from '@lobechat/model-runtime';
import type { ModelUsage, OpenAIChatMessage } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ReasoningEffortLevel } from 'model-bank/aiModel';

import type { LobeChatDatabase } from '@/database/type';
import { AiGenerationService } from '@/server/services/aiGeneration';

import { BaseService } from '../common/base.service';
import { ApiException, codeForStatus } from '../common/errors';
import type {
  ObjectGeneration,
  ObjectGenerationRequest,
  TextGeneration,
  TextGenerationRequest,
} from '../types/text-generation.type';
import { assertReasoningEffortLevel } from './reasoning-effort';

type Input = Pick<TextGenerationRequest, 'messages' | 'model' | 'prompt' | 'provider' | 'system'>;

export interface ModelTarget {
  model: string;
  provider: string;
}

export interface ObjectTarget extends ModelTarget {
  reasoning: Pick<GenerateObjectPayload, 'reasoning_effort' | 'thinking'>;
}

/**
 * Runtime statuses that describe the caller's request (budget, quota, input),
 * kept as they are. Others — provider auth, outages and the runtime's own 4xx
 * codes such as 471 — are the provider's problem and answer 500 `upstream_error`.
 */
const CALLER_STATUSES = new Set([400, 402, 413, 422, 429]);

const toUsage = (usage: ModelUsage | undefined): TextGeneration['usage'] =>
  usage
    ? {
        cachedInputTokens: usage.inputCachedTokens ?? null,
        inputTokens: usage.totalInputTokens ?? null,
        outputTokens: usage.totalOutputTokens ?? null,
        reasoningTokens: usage.outputReasoningTokens ?? null,
        totalTokens: usage.totalTokens ?? null,
      }
    : null;

const pickString = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value : undefined;

/**
 * A model-runtime failure (`{ errorType, error }`) or a raw provider error as an
 * API error: budget / quota / input refusals keep their status (402 / 429 /
 * 400…), anything else answers 500 `upstream_error` with the provider's reason.
 */
const toApiError = (error: unknown): unknown => {
  if (error instanceof ApiException || !error || typeof error !== 'object') return error;
  const record = error as {
    error?: { message?: unknown };
    errorType?: unknown;
    message?: unknown;
    status?: unknown;
  };
  const errorType = record.errorType;
  const status =
    typeof errorType === 'number'
      ? errorType
      : typeof errorType === 'string'
        ? getErrorCodeSpec(errorType)?.httpStatus
        : typeof record.status === 'number'
          ? record.status
          : undefined;
  if (status === undefined && errorType === undefined) return error;

  const reason =
    pickString(record.error?.message) ?? pickString(record.message) ?? String(errorType ?? status);
  const label = typeof errorType === 'string' ? `${errorType}: ${reason}` : reason;
  if (status && CALLER_STATUSES.has(status))
    return new ApiException(status as 400, codeForStatus(status), label);
  return new ApiException(500, 'upstream_error', `Model provider error (${label})`);
};

/**
 * The answer for a generation its `signal` stopped. The controller's deadline
 * (`TimeoutError`) is a 500 `upstream_timeout` that points at `stream: true`
 * (not a 504: the edge in front of the app replaces a 504's body with its own
 * error page); any other abort means the caller went away, and its 499 only
 * labels the access log.
 */
const toAbortError = (signal: AbortSignal): ApiException =>
  (signal.reason as { name?: unknown } | undefined)?.name === 'TimeoutError'
    ? new ApiException(
        500,
        'upstream_timeout',
        'The model did not finish within the time limit of a non-streaming request. Send `stream: true` for long generations.',
      )
    : new ApiException(
        499 as ContentfulStatusCode,
        'bad_request',
        'The client closed the request before the model answered',
      );

/**
 * One-shot text and JSON generation over the same model runtime as the app's
 * `aiChat.outputJSON` (structured output) and server-side completions. Spend is
 * attributed to the public API; nothing is stored as a conversation.
 */
export class TextGenerationRestService extends BaseService {
  constructor(db: LobeChatDatabase, userId: string | null, workspaceId?: string) {
    super(db, userId, workspaceId);
  }

  private get ai() {
    return new AiGenerationService(this.db, this.userId, this.workspaceId);
  }

  /**
   * Model and provider, defaulting both together so a bare `model` keeps its own provider.
   * Refuses a model the caller may not use, before anything is spent.
   */
  async resolveModel(input: Input): Promise<ModelTarget> {
    const model = input.model ?? DEFAULT_MODEL;
    const provider = input.provider ?? (input.model ? undefined : DEFAULT_PROVIDER);
    if (!provider) {
      throw new ApiException(400, 'validation_error', 'Invalid request: provider is required', [
        { message: 'Required when `model` is set', path: 'body.provider' },
      ]);
    }

    const permission = await this.resolveOperationPermission('AI_MODEL_INVOKE', {
      targetModelId: model,
    });
    if (!permission.isPermitted) {
      throw this.createAuthorizationError(permission.message || 'Not allowed to use this model');
    }
    return { model, provider };
  }

  async resolveObjectTarget(input: ObjectGenerationRequest): Promise<ObjectTarget> {
    const target = await this.resolveModel(input);
    return {
      ...target,
      reasoning: input.reasoningEffort ? await this.reasoningOf(target, input.reasoningEffort) : {},
    };
  }

  private async reasoningOf(
    { model, provider }: ModelTarget,
    level: ReasoningEffortLevel,
  ): Promise<ObjectTarget['reasoning']> {
    const modelReasoningEffort = await assertReasoningEffortLevel(
      { db: this.db, userId: this.userId, workspaceId: this.workspaceId },
      { model, provider },
      level,
    );

    const { reasoning_effort, thinking } = applyModelExtendParams({
      chatConfig: { reasoningEffort: level },
      extendParams: undefined,
      model,
      reasoningEffort: modelReasoningEffort,
    });
    return {
      reasoning_effort: reasoning_effort as GenerateObjectPayload['reasoning_effort'],
      thinking: thinking as GenerateObjectPayload['thinking'],
    };
  }

  private static messagesOf(input: Input): OpenAIChatMessage[] {
    return [
      ...(input.system ? [{ content: input.system, role: 'system' as const }] : []),
      ...(input.messages ?? []),
      ...(input.prompt ? [{ content: input.prompt, role: 'user' as const }] : []),
    ];
  }

  /**
   * `signal` stops the model call (and its fallbacks) when the caller goes away
   * or the controller's deadline passes, so nothing keeps running for no one.
   */
  async generateText(
    input: TextGenerationRequest,
    target?: ModelTarget,
    signal?: AbortSignal,
  ): Promise<TextGeneration> {
    const { model, provider } = target ?? (await this.resolveModel(input));
    try {
      const result = await this.ai.generateText(
        {
          maxTokens: input.maxTokens,
          messages: TextGenerationRestService.messagesOf(input),
          model,
          provider,
          temperature: input.temperature,
        },
        { metadata: { trigger: RequestTrigger.Api }, signal },
      );
      // A stream the abort cut short can still end without an error: its text is partial.
      signal?.throwIfAborted();
      return {
        finishReason: result.finishReason ?? null,
        model,
        provider,
        reasoning: result.reasoning ?? null,
        text: result.text,
        usage: toUsage(result.usage),
      };
    } catch (error) {
      throw signal?.aborted ? toAbortError(signal) : toApiError(error);
    }
  }

  async generateObject(
    input: ObjectGenerationRequest,
    target?: ObjectTarget,
    signal?: AbortSignal,
  ): Promise<ObjectGeneration> {
    const { model, provider, reasoning } = target ?? (await this.resolveObjectTarget(input));
    let object: unknown;
    let usage: ModelUsage | undefined;
    try {
      object = await this.ai.generateObject(
        {
          messages: TextGenerationRestService.messagesOf(input),
          model,
          provider,
          ...reasoning,
          schema: {
            description: input.schemaDescription,
            name: input.schemaName,
            schema: input.schema,
            strict: input.strict,
          },
        },
        {
          metadata: { trigger: RequestTrigger.Api },
          onUsage: (reported) => {
            usage = reported;
          },
          signal,
        },
      );
    } catch (error) {
      if (signal?.aborted) throw toAbortError(signal);
      if (error instanceof StructuredOutputError) object = undefined;
      else throw toApiError(error);
    }

    if (!object || typeof object !== 'object' || Array.isArray(object)) {
      throw new ApiException(
        422,
        'unprocessable_entity',
        'The model reply was not a JSON object matching the schema',
      );
    }
    return { model, object: object as Record<string, unknown>, provider, usage: toUsage(usage) };
  }
}
