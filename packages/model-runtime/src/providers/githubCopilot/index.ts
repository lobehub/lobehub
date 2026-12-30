import Anthropic from '@anthropic-ai/sdk';
import { type ChatModelCard } from '@lobechat/types';
import { ModelProvider } from 'model-bank';
import OpenAI from 'openai';

import { buildDefaultAnthropicPayload } from '../../core/anthropicCompatible';
import { type LobeRuntimeAI } from '../../core/BaseAI';
import { pruneReasoningPayload } from '../../core/contextBuilders/openai';
import { transformResponseAPIToStream } from '../../core/openaiCompatible';
import { withAnthropicBeta } from '../../core/protocols/anthropicMessages/betaHeaders';
import { AnthropicStream } from '../../core/protocols/anthropicMessages/stream';
import {
  resolveDropMismatchedThinking,
  THINKING_BINDING_BETA,
} from '../../core/protocols/anthropicMessages/thinkingBinding';
import { withAcceptedToolUseIds } from '../../core/protocols/anthropicMessages/toolUseId';
import { convertOpenAIMessages } from '../../core/protocols/openaiChatCompletions/messages';
import { OpenAIStream } from '../../core/protocols/openaiChatCompletions/stream';
import { convertOpenAIResponseInputs } from '../../core/protocols/openaiResponses/inputs';
import { OpenAIResponsesStream } from '../../core/protocols/openaiResponses/stream';
import { withProviderEvents } from '../../core/providerEvents';
import { type ChatMethodOptions, type ChatStreamPayload } from '../../types';
import { AgentRuntimeErrorType } from '../../types/error';
import { AgentRuntimeError } from '../../utils/createError';
import { debugPayload, debugResponse, debugStream } from '../../utils/debugStream';
import { getModelPricing } from '../../utils/getModelPricing';
import { StreamingResponse } from '../../utils/response';
import {
  createSignatureChannelId,
  createSignatureScope,
  type SignatureScopeKind,
} from '../../utils/signatureScope';
import { assertToolLimits } from '../../utils/validateToolLimits';
import { normalizeClaudeThinkingHistoryMessages } from '../anthropic/claudeThinkingHistory';
import { resolveAnthropicEffort } from '../anthropic/modelId';
import { isResponsesAPIModel } from '../openai/modelId';

const COPILOT_BASE_URL = 'https://api.githubcopilot.com';
const TOKEN_EXCHANGE_URL = 'https://api.github.com/copilot_internal/v2/token';

const MAX_TOTAL_ATTEMPTS = 5;
const MAX_RATE_LIMIT_RETRIES = 3;
const QUOTA_EXHAUSTION_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

const debugParams = {
  chatCompletion: () => process.env.DEBUG_GITHUBCOPILOT_CHAT_COMPLETION === '1',
  responses: () => process.env.DEBUG_GITHUBCOPILOT_RESPONSES === '1',
};

interface CachedToken {
  expiresAt: number;
  token: string;
}

class CopilotTokenManager {
  private cache = new Map<string, CachedToken>();
  private pendingRefresh = new Map<string, Promise<string>>();

  async getToken(githubToken: string): Promise<string> {
    const cacheKey = this.hashToken(githubToken);
    const cached = this.cache.get(cacheKey);

    // Check if cache is valid (refresh 5 minutes early)
    if (cached && Date.now() < cached.expiresAt - 300_000) {
      return cached.token;
    }

    // Avoid concurrent refresh for the same PAT
    const pending = this.pendingRefresh.get(cacheKey);
    if (pending) return pending;

    const refreshPromise = this.exchangeToken(githubToken, cacheKey);
    this.pendingRefresh.set(cacheKey, refreshPromise);

    try {
      return await refreshPromise;
    } finally {
      this.pendingRefresh.delete(cacheKey);
    }
  }

  invalidate(githubToken: string): void {
    const cacheKey = this.hashToken(githubToken);
    this.cache.delete(cacheKey);
  }

  private hashToken(token: string): string {
    // Simple hash using last 8 characters to avoid storing full token
    return token.slice(-8);
  }

  private async exchangeToken(githubToken: string, cacheKey: string): Promise<string> {
    const response = await fetch(TOKEN_EXCHANGE_URL, {
      headers: {
        'Accept': 'application/json',
        'Authorization': `Token ${githubToken}`,
        'User-Agent': 'LobeChat/1.0',
      },
      method: 'GET',
    });

    if (response.status === 401) {
      throw AgentRuntimeError.createError(AgentRuntimeErrorType.InvalidGithubCopilotToken, {
        message: 'Invalid GitHub Personal Access Token',
      });
    }
    if (response.status === 403) {
      throw AgentRuntimeError.createError(AgentRuntimeErrorType.PermissionDenied, {
        message: 'No GitHub Copilot subscription or access denied',
      });
    }
    if (!response.ok) {
      throw AgentRuntimeError.createError(AgentRuntimeErrorType.ProviderBizError, {
        message: `Token exchange failed: ${response.status} ${response.statusText}`,
      });
    }

    const data = await response.json();
    if (!data?.token || typeof data.expires_at !== 'number') {
      throw AgentRuntimeError.createError(AgentRuntimeErrorType.ProviderBizError, {
        message: 'Invalid token response format',
      });
    }

    this.cache.set(cacheKey, {
      expiresAt: data.expires_at * 1000,
      token: data.token,
    });

    return data.token;
  }
}

// Singleton token manager
const tokenManager = new CopilotTokenManager();

export interface LobeGithubCopilotAIParams {
  apiKey?: string;
  /**
   * Cached bearer token from previous OAuth exchange
   */
  bearerToken?: string;
  /**
   * Bearer token expiration timestamp (ms)
   */
  bearerTokenExpiresAt?: number;
  /**
   * OAuth access token (e.g., GitHub's ghu_xxx)
   */
  oauthAccessToken?: string;
}

export class LobeGithubCopilotAI implements LobeRuntimeAI {
  baseURL = COPILOT_BASE_URL;
  private accountChannelId?: Promise<string>;
  private cachedBearerToken?: string;
  private githubToken: string;

  constructor({
    apiKey,
    oauthAccessToken,
    bearerToken,
    bearerTokenExpiresAt,
  }: LobeGithubCopilotAIParams = {}) {
    // Priority 1: Use cached bearer token if still valid (refresh 5 minutes early)
    if (bearerToken && bearerTokenExpiresAt && Date.now() < bearerTokenExpiresAt - 300_000) {
      this.cachedBearerToken = bearerToken;
      this.githubToken = oauthAccessToken || apiKey || '';
    }
    // Priority 2: Use OAuth access token for exchange
    else if (oauthAccessToken) {
      this.githubToken = oauthAccessToken;
    }
    // Priority 3: Use traditional PAT
    else if (apiKey) {
      this.githubToken = apiKey;
    } else {
      throw AgentRuntimeError.createError(AgentRuntimeErrorType.InvalidGithubCopilotToken, {
        message: 'GitHub Personal Access Token or OAuth token is required',
      });
    }
  }

  private async getSignatureScope(
    model: string,
    kind: SignatureScopeKind,
    protocol: 'chat_completions' | 'responses',
  ) {
    const accountToken = this.githubToken || this.cachedBearerToken;
    if (!accountToken) return undefined;

    this.accountChannelId ??= createSignatureChannelId('github-copilot-account', accountToken);

    return createSignatureScope({
      kind,
      model,
      protocol,
      source: {
        apiType: 'openai',
        channelId: await this.accountChannelId,
        provider: ModelProvider.GithubCopilot,
      },
    });
  }

  async chat(payload: ChatStreamPayload, options?: ChatMethodOptions) {
    // Pre-flight: abort before dispatching if tools exceed the Copilot 128-tool limit
    if (payload.tools && payload.tools.length > 0) {
      assertToolLimits({
        model: payload.model,
        provider: ModelProvider.GithubCopilot,
        tools: payload.tools,
      });
    }

    return this.executeWithRetry(async () => {
      const inputStartAt = Date.now();

      // Use cached bearer token if available, otherwise exchange
      const bearerToken = this.cachedBearerToken || (await tokenManager.getToken(this.githubToken));

      const { model, ...rest } = this.handlePayload(payload);
      const shouldStream = rest.stream !== false;

      if (model.toLowerCase().includes('claude')) {
        const anthropicClient = new Anthropic({
          apiKey: bearerToken,
          baseURL: this.baseURL,
          defaultHeaders: {
            'Authorization': `Bearer ${bearerToken}`,
            'Copilot-Integration-Id': 'vscode-chat',
            'Editor-Plugin-Version': 'LobeChat/1.0',
            'Editor-Version': 'LobeChat/1.0',
            'anthropic-version': '2023-06-01',
          },
        });

        const anthropicPayload = await buildDefaultAnthropicPayload({
          ...(rest as ChatStreamPayload),
          // The Messages API reads only `effort`; map the unified `reasoning_effort` like the Anthropic adapter.
          effort: resolveAnthropicEffort(model, rest.effort, rest.reasoning_effort),
          // GPT and Claude share this provider, so a topic can hold signatures Claude refuses.
          messages: withAcceptedToolUseIds(
            normalizeClaudeThinkingHistoryMessages((rest as ChatStreamPayload).messages),
            model,
            model,
          ),
          model,
        });

        const droppingThinking = payload.dropMismatchedThinking
          ? resolveDropMismatchedThinking(anthropicPayload.thinking)
          : undefined;
        const finalPayload = {
          ...anthropicPayload,
          ...(droppingThinking && { thinking: droppingThinking }),
          stream: shouldStream,
        };

        if (debugParams.chatCompletion()) {
          debugPayload(finalPayload);
        }

        const responsePromise = anthropicClient.messages.create(
          {
            ...finalPayload,
            metadata: options?.user ? { user_id: options.user } : undefined,
          },
          {
            headers: droppingThinking
              ? withAnthropicBeta(THINKING_BINDING_BETA, options?.requestHeaders)
              : options?.requestHeaders,
            signal: options?.signal,
          },
        );
        const response = withProviderEvents(
          await responsePromise,
          await responsePromise.asResponse?.(),
          options?.onProviderEvent,
        );

        const pricing = await getModelPricing(
          model,
          ModelProvider.GithubCopilot,
          options?.pricingContext,
        );

        const streamResponse = response as any;
        const [prod, useForDebug] = streamResponse.tee();

        if (debugParams.chatCompletion()) {
          const useForDebugStream =
            useForDebug instanceof ReadableStream ? useForDebug : useForDebug.toReadableStream();

          debugStream(useForDebugStream).catch(console.error);
        }

        return StreamingResponse(
          AnthropicStream(prod, {
            callbacks: options?.callback,
            inputStartAt,
            payload: {
              model,
              pricing,
              provider: ModelProvider.GithubCopilot,
            },
          }),
          { headers: options?.headers },
        );
      }

      const client = new OpenAI({
        apiKey: bearerToken,
        baseURL: COPILOT_BASE_URL,
        defaultHeaders: {
          'Copilot-Integration-Id': 'vscode-chat',
          'Editor-Plugin-Version': 'LobeChat/1.0',
          'Editor-Version': 'LobeChat/1.0',
        },
      });

      if (
        isResponsesAPIModel(model) ||
        model.toLowerCase().includes('oswe') ||
        (payload as any).apiMode === 'responses'
      ) {
        const {
          messages,
          reasoning_effort,
          tools,
          reasoning,
          max_tokens,
          verbosity,
          dropMismatchedThinking: _dmt,
          preserveThinking: _pt,
          frequency_penalty: _frequencyPenalty,
          presence_penalty: _presencePenalty,
          top_p: _topP,
          temperature: _temperature,
          apiMode: _apiMode,
          ...responseRest
        } = rest as any;

        const reasoningSignatureScope = await this.getSignatureScope(
          model,
          'reasoning',
          'responses',
        );
        const input = await convertOpenAIResponseInputs(messages as any, {
          forceImageBase64: true,
          reasoningSignatureScope,
          strictToolPairing: true,
        });

        const responseTools = tools?.map(this.convertChatCompletionToolToResponseTool);
        const responsePayload = {
          ...responseRest,
          ...(reasoning || reasoning_effort
            ? {
                reasoning: {
                  ...reasoning,
                  ...(reasoning_effort && { effort: reasoning_effort }),
                  summary: 'detailed',
                },
              }
            : {}),
          ...(max_tokens && { max_output_tokens: max_tokens }),
          text: verbosity ? { verbosity } : undefined,
          input,
          model,
          stream: shouldStream,
          ...(responseTools ? { tools: responseTools } : {}),
        };

        if (debugParams.responses()) {
          debugPayload(responsePayload);
        }

        const responsePromise = client.responses.create(responsePayload, {
          signal: options?.signal,
        });
        const response = withProviderEvents(
          await responsePromise,
          await responsePromise.asResponse?.(),
          options?.onProviderEvent,
        );

        if (shouldStream) {
          const stream = response as any;
          const [prod, useForDebug] = stream.tee();

          if (debugParams.responses()) {
            const useForDebugStream =
              useForDebug instanceof ReadableStream ? useForDebug : useForDebug.toReadableStream();

            debugStream(useForDebugStream).catch(console.error);
          }

          return StreamingResponse(
            OpenAIResponsesStream(prod, {
              callbacks: options?.callback,
              payload: {
                model,
                provider: ModelProvider.GithubCopilot,
                reasoningSignatureScope,
              },
            }),
            { headers: options?.headers },
          );
        }

        const responseStream = transformResponseAPIToStream(response as OpenAI.Responses.Response);

        if (debugParams.responses()) {
          debugResponse(response);
        }

        return StreamingResponse(
          OpenAIResponsesStream(responseStream, {
            callbacks: options?.callback,
            enableStreaming: false,
            payload: {
              model,
              provider: ModelProvider.GithubCopilot,
              reasoningSignatureScope,
            },
          }),
          { headers: options?.headers },
        );
      }

      const {
        apiMode: _,
        dropMismatchedThinking: _dmt,
        preserveThinking: _pt,
        ...cleanedRest
      } = rest as any;
      const thoughtSignatureScope = await this.getSignatureScope(
        model,
        'thought_signature',
        'chat_completions',
      );
      const messages = await convertOpenAIMessages(cleanedRest.messages as any, {
        forceImageBase64: true,
        thoughtSignatureScope,
      });

      const chatCompletionPayload = {
        ...cleanedRest,
        messages,
        model,
        stream: shouldStream,
      } as OpenAI.ChatCompletionCreateParamsStreaming;

      if (debugParams.chatCompletion()) {
        debugPayload(chatCompletionPayload);
      }

      const responsePromise = client.chat.completions.create(chatCompletionPayload, {
        signal: options?.signal,
      });
      let response = withProviderEvents(
        await responsePromise,
        await responsePromise.asResponse?.(),
        options?.onProviderEvent,
      );

      if (shouldStream && debugParams.chatCompletion()) {
        const [prod, useForDebug] = (response as any).tee();
        const useForDebugStream =
          useForDebug instanceof ReadableStream ? useForDebug : useForDebug.toReadableStream();

        debugStream(useForDebugStream).catch(console.error);
        response = prod;
      }

      if (!shouldStream && debugParams.chatCompletion()) {
        debugResponse(response);
      }

      return StreamingResponse(
        OpenAIStream(response, {
          callbacks: options?.callback,
          payload: { model, provider: ModelProvider.GithubCopilot, thoughtSignatureScope },
        }),
        { headers: options?.headers },
      );
    });
  }

  async models(): Promise<ChatModelCard[]> {
    return this.executeWithRetry(
      async () => {
        const bearerToken =
          this.cachedBearerToken || (await tokenManager.getToken(this.githubToken));

        const response = await fetch(`${COPILOT_BASE_URL}/models`, {
          headers: {
            'Accept': 'application/json',
            'Authorization': `Bearer ${bearerToken}`,
            'Copilot-Integration-Id': 'vscode-chat',
            'Editor-Plugin-Version': 'LobeChat/1.0',
            'Editor-Version': 'LobeChat/1.0',
          },
          method: 'GET',
        });

        if (!response.ok) {
          throw Object.assign(
            new Error('GitHub Copilot models API request failed', {
              cause: { status: response.status },
            }),
            {
              status: response.status,
            },
          );
        }

        const data = await response.json();

        // Transform Copilot models to ChatModelCard format
        return (data.models || data.data || []).map((model: any) => ({
          displayName: model.name || model.id,
          enabled: true,
          id: model.id || model.name,
          type: 'chat',
        }));
      },
      { mapError: false },
    );
  }

  private handlePayload(payload: ChatStreamPayload) {
    const { model } = payload;

    // Reasoning models: disable stream, prune unsupported params
    if (model.startsWith('o1') || model.startsWith('o3') || model.startsWith('o4')) {
      return { ...pruneReasoningPayload(payload), stream: false };
    }

    return { ...payload, stream: true };
  }

  private convertChatCompletionToolToResponseTool = (tool: any): OpenAI.Responses.Tool => {
    return { type: tool.type, ...tool.function } as any;
  };

  private async executeWithRetry<T>(
    fn: () => Promise<T>,
    options: { mapError?: boolean } = {},
  ): Promise<T> {
    let totalAttempts = 0;
    let hasRefreshedAuth = false;
    let rateLimitAttempts = 0;

    while (totalAttempts < MAX_TOTAL_ATTEMPTS) {
      totalAttempts++;

      try {
        return await fn();
      } catch (error: any) {
        const status = error?.status ?? error?.error?.status ?? error?.response?.status;

        // 401: Refresh token once (only if we have an exchange credential to fall back to)
        if (status === 401 && !hasRefreshedAuth && this.githubToken) {
          hasRefreshedAuth = true;
          this.cachedBearerToken = undefined;
          tokenManager.invalidate(this.githubToken);
          continue;
        }

        // 429: Rate limit retry with exponential backoff
        if (status === 429 && rateLimitAttempts < MAX_RATE_LIMIT_RETRIES) {
          rateLimitAttempts++;
          const retryAfter = this.getRetryAfterMs(error) ?? 1000 * Math.pow(2, rateLimitAttempts);

          // If retry-after exceeds the quota exhaustion threshold, surface immediately
          if (retryAfter > QUOTA_EXHAUSTION_THRESHOLD_MS) {
            if (options.mapError === false) throw error;
            throw this.mapError(error);
          }

          await new Promise<void>((resolve) => {
            setTimeout(resolve, Math.min(retryAfter, 10_000));
          });
          continue;
        }

        // Map and throw
        if (options.mapError === false) throw error;
        throw this.mapError(error);
      }
    }

    if (options.mapError === false) {
      throw new Error('Max retry attempts exceeded', {
        cause: { endpoint: this.baseURL },
      });
    }

    throw AgentRuntimeError.chat({
      endpoint: this.baseURL,
      error: { message: 'Max retry attempts exceeded' },
      errorType: AgentRuntimeErrorType.ProviderBizError,
      provider: ModelProvider.GithubCopilot,
    });
  }

  private getRetryAfterMs(error: any): number | undefined {
    const header = error?.response?.headers?.get?.('Retry-After');
    if (header) {
      const seconds = parseInt(header, 10);
      if (!isNaN(seconds)) return seconds * 1000;
    }
    return undefined;
  }

  private mapError(error: any) {
    const status = error?.status ?? error?.error?.status;

    switch (status) {
      case 401: {
        return AgentRuntimeError.chat({
          endpoint: this.baseURL,
          error,
          errorType: AgentRuntimeErrorType.InvalidGithubCopilotToken,
          provider: ModelProvider.GithubCopilot,
        });
      }
      case 403: {
        return AgentRuntimeError.chat({
          endpoint: this.baseURL,
          error,
          errorType: AgentRuntimeErrorType.PermissionDenied,
          provider: ModelProvider.GithubCopilot,
        });
      }
      case 429: {
        return AgentRuntimeError.chat({
          endpoint: this.baseURL,
          error,
          errorType: AgentRuntimeErrorType.QuotaLimitReached,
          provider: ModelProvider.GithubCopilot,
        });
      }
      default: {
        return AgentRuntimeError.chat({
          endpoint: this.baseURL,
          error,
          errorType: AgentRuntimeErrorType.ProviderBizError,
          provider: ModelProvider.GithubCopilot,
        });
      }
    }
  }
}

export default LobeGithubCopilotAI;
