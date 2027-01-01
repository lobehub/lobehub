import type { ChatModelCard } from '@lobechat/types';
import { ModelProvider } from 'model-bank';

import type { LobeRuntimeAI } from '../../core/BaseAI';
import { dropMessageReasoning } from '../../core/contextBuilders/openai';
import {
  captureRawProviderResponse,
  finalizeProviderResponse,
  initializeProviderDiagnostics,
  observeProviderReadableStream,
  recordProviderError,
} from '../../core/providerDiagnostics';
import { observeProviderEvents } from '../../core/providerEvents';
import { createCallbacksTransformer } from '../../core/streams';
import {
  CloudflareStreamTransformer,
  DEFAULT_BASE_URL_PREFIX,
  desensitizeCloudflareUrl,
  fillUrl,
} from '../../core/streams/cloudflare';
import type { ChatMethodOptions, ChatStreamPayload } from '../../types';
import { AgentRuntimeErrorType } from '../../types/error';
import { AgentRuntimeError } from '../../utils/createError';
import { debugStream } from '../../utils/debugStream';
import { StreamingResponse } from '../../utils/response';
import { isCloudflareAddress } from './address';
import { recordCloudflareStreamChunk } from './providerDiagnostics';

export interface CloudflareModelCard {
  description: string;
  name: string;
  properties?: Record<string, string>;
  task?: {
    description?: string;
    name: string;
  };
}

/**
 * Walks common upstream error shapes (Error, { message }, { error: { message } },
 * { error: { error: { message } } }, strings, { status }) and returns the most
 * informative human-readable string available. Returns undefined when nothing
 * useful can be recovered, letting the caller decide on a fallback.
 */
function extractProviderErrorMessage(err: unknown): string | undefined {
  if (err === null || err === undefined) return undefined;
  if (typeof err === 'string') return err || undefined;
  if (err instanceof Error) return err.message;
  if (typeof err !== 'object') return String(err);

  const obj = err as Record<string, unknown>;
  if (typeof obj.message === 'string' && obj.message) return obj.message;
  if (obj.error !== undefined) {
    const inner = extractProviderErrorMessage(obj.error);
    if (inner) return inner;
  }
  if (typeof obj.status === 'number') return `HTTP ${obj.status}`;
  return undefined;
}

export interface LobeCloudflareParams {
  apiKey?: string;
  baseURLOrAccountID?: string;
  fetch?: typeof fetch;
}

export class LobeCloudflareAI implements LobeRuntimeAI {
  baseURL: string;
  accountID: string;
  apiKey?: string;
  private requestFetch: LobeCloudflareParams['fetch'];

  constructor({ apiKey, baseURLOrAccountID, fetch }: LobeCloudflareParams = {}) {
    if (!baseURLOrAccountID) {
      throw AgentRuntimeError.createError(AgentRuntimeErrorType.InvalidProviderAPIKey);
    }
    if (isCloudflareAddress(baseURLOrAccountID)) {
      this.baseURL = baseURLOrAccountID.endsWith('/')
        ? baseURLOrAccountID
        : baseURLOrAccountID + '/';
      // Try get accountID from baseURL
      this.accountID = baseURLOrAccountID.replaceAll(/^.*\/([\da-f]{32})\/.*$/gi, '$1');
    } else {
      if (!apiKey) {
        throw AgentRuntimeError.createError(AgentRuntimeErrorType.InvalidProviderAPIKey);
      }
      this.accountID = baseURLOrAccountID;
      this.baseURL = fillUrl(baseURLOrAccountID);
    }
    this.apiKey = apiKey;
    this.requestFetch = fetch;
  }

  async chat(payload: ChatStreamPayload, options?: ChatMethodOptions): Promise<Response> {
    // Remove internal parameters to prevent sending them to Cloudflare API
    const {
      messages,
      model,
      tools,
      apiMode: _,
      dropMismatchedThinking: _dropMismatchedThinking,
      preserveThinking: _preserveThinking,
      ...restPayload
    } = payload;
    const functions = tools?.map((tool) => tool.function);
    const headers = options?.headers || {};
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }
    // Relative to the address, whatever the name of the model looks like.
    const url = new URL(`./${model}`, this.baseURL);
    const desensitizedEndpoint = desensitizeCloudflareUrl(url.toString());
    const requestPayload = {
      tools: functions,
      ...restPayload,
      messages: dropMessageReasoning(messages),
    };
    const providerResponseDiagnostics = initializeProviderDiagnostics({
      apiMode: 'cloudflare_workers_ai',
      diagnostics: options?.diagnostics,
      endpoint: desensitizedEndpoint,
      payload: requestPayload,
      sentAt: Date.now(),
    });

    let response: Response;
    try {
      const send = this.requestFetch ?? fetch;
      response = await send(url, {
        body: JSON.stringify(requestPayload),
        headers: { 'Content-Type': 'application/json', ...headers },
        method: 'POST',
        signal: options?.signal,
      });
    } catch (error) {
      recordProviderError(providerResponseDiagnostics, error);
      await finalizeProviderResponse(providerResponseDiagnostics, options?.signal);
      throw AgentRuntimeError.chat({
        endpoint: desensitizeCloudflareUrl(this.baseURL),
        error: error as any,
        errorType: AgentRuntimeErrorType.ProviderBizError,
        message: extractProviderErrorMessage(error) ?? 'Cloudflare API request failed',
        provider: ModelProvider.Cloudflare,
      });
    }
    if (providerResponseDiagnostics) {
      providerResponseDiagnostics.responseReceivedAt = Date.now();
      providerResponseDiagnostics.status = response.status;
      captureRawProviderResponse(providerResponseDiagnostics, response);
    }

    if (response.status === 400) {
      const bodyText = await response.text().catch(() => '');
      let parsedBody: unknown = bodyText;
      if (bodyText) {
        try {
          parsedBody = JSON.parse(bodyText);
        } catch {
          // keep raw text
        }
      }
      const error = AgentRuntimeError.chat({
        endpoint: desensitizedEndpoint,
        error:
          parsedBody && typeof parsedBody === 'object'
            ? parsedBody
            : { body: bodyText, status: 400 },
        errorType: AgentRuntimeErrorType.ProviderBizError,
        message:
          extractProviderErrorMessage(parsedBody) ||
          bodyText ||
          'Cloudflare API returned 400 Bad Request',
        provider: ModelProvider.Cloudflare,
      });
      recordProviderError(providerResponseDiagnostics, error);
      await finalizeProviderResponse(providerResponseDiagnostics, options?.signal);
      throw error;
    }

    // Only tee when debugging
    const observedBody = observeProviderReadableStream(
      response.body!,
      providerResponseDiagnostics,
      recordCloudflareStreamChunk,
      options?.signal,
    );
    let responseBody: ReadableStream;
    if (process.env.DEBUG_CLOUDFLARE_CHAT_COMPLETION === '1') {
      const [prod, useForDebug] = observedBody.tee();
      debugStream(useForDebug).catch();
      responseBody = prod;
    } else {
      responseBody = observedBody;
    }

    return StreamingResponse(
      responseBody
        .pipeThrough(observeProviderEvents(options?.onProviderEvent))
        .pipeThrough(new TransformStream(new CloudflareStreamTransformer()))
        .pipeThrough(createCallbacksTransformer(options?.callback)),
      { headers: options?.headers },
    );
  }

  async models(): Promise<ChatModelCard[]> {
    const { LOBE_DEFAULT_MODEL_LIST } = await import('model-bank');

    const url = `${DEFAULT_BASE_URL_PREFIX}/client/v4/accounts/${this.accountID}/ai/models/search`;
    const response = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'GET',
    });
    const json = await response.json();

    const modelList: CloudflareModelCard[] | undefined = json.result;

    if (!Array.isArray(modelList)) {
      throw new Error('Cloudflare models API returned an invalid response', { cause: json });
    }

    return modelList
      .map((model) => {
        const knownModel = LOBE_DEFAULT_MODEL_LIST.find(
          (m) => model.name.toLowerCase() === m.id.toLowerCase(),
        );

        return {
          contextWindowTokens: model.properties?.max_total_tokens
            ? Number(model.properties.max_total_tokens)
            : (knownModel?.contextWindowTokens ?? undefined),
          displayName:
            knownModel?.displayName ??
            (model.properties?.['beta'] === 'true' ? `${model.name} (Beta)` : undefined),
          enabled: knownModel?.enabled || false,
          functionCall:
            model.description.toLowerCase().includes('function call') ||
            model.properties?.['function_calling'] === 'true' ||
            knownModel?.abilities?.functionCall ||
            false,
          id: model.name,
          reasoning:
            model.name.toLowerCase().includes('deepseek-r1') ||
            knownModel?.abilities?.reasoning ||
            false,
          vision:
            model.name.toLowerCase().includes('vision') ||
            model.task?.name.toLowerCase().includes('image-to-text') ||
            model.description.toLowerCase().includes('vision') ||
            knownModel?.abilities?.vision ||
            false,
        };
      })
      .filter(Boolean) as ChatModelCard[];
  }
}
