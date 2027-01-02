import { AgentRuntimeErrorType } from '@lobechat/types';
import createDebug from 'debug';

import { convertTextToSpeechUsage } from '../../core/usageConverters/tts';
import type { ILobeAgentRuntimeErrorType } from '../../types/error';
import type { CloneVoiceOptions, CloneVoicePayload, CloneVoiceResponse } from '../../types/tts';
import { toCloneVoiceAudioBlob } from '../../types/tts';
import type { ChatCompletionErrorPayload } from '../../types/type';
import { AgentRuntimeError } from '../../utils/createError';
import { getModelPricing } from '../../utils/getModelPricing';
import type { ModelIdMappingOptions } from '../../utils/modelIdMapping';

const log = createDebug('lobe-tts:qwen:clone');

export const QWEN_DEFAULT_CLONE_MODEL = 'qwen3-tts-1.7b';

export interface QwenCloneVoiceOptions extends CloneVoiceOptions, ModelIdMappingOptions {
  apiKey: string;
  /** OpenAI-compatible worker base URL, with or without a trailing `/v1`. */
  baseURL: string;
  /** Provider id used for pricing lookup and error payloads. */
  provider: string;
}

const HTTP_ERROR_TYPES: Record<number, ILobeAgentRuntimeErrorType> = {
  401: AgentRuntimeErrorType.InvalidProviderAPIKey,
  402: AgentRuntimeErrorType.InsufficientQuota,
  403: AgentRuntimeErrorType.PermissionDenied,
  429: AgentRuntimeErrorType.RateLimitExceeded,
};

interface QwenCloneVoiceApiResponse {
  demo_audio?: string;
  model?: string;
  name?: string;
  voice_id?: string;
}

interface QwenCloneVoiceErrorBody {
  detail?: unknown;
  error?: string | { message?: string };
  message?: string;
}

class QwenCloneVoiceError extends Error {
  constructor(
    message: string,
    readonly errorType: ILobeAgentRuntimeErrorType,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

const trimTrailingSlashes = (value: string) => {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end--;
  return value.slice(0, end);
};

/**
 * Resolves the `/v1/voices/clone` endpoint from a baseURL that may or may not already end in `/v1`.
 */
export const resolveQwenCloneVoiceURL = (baseURL: string): string => {
  const clean = trimTrailingSlashes(baseURL.trim());
  if (!clean) return '/v1/voices/clone';
  return /\/v1$/i.test(clean) ? `${clean}/voices/clone` : `${clean}/v1/voices/clone`;
};

const readErrorBody = async (response: Response): Promise<QwenCloneVoiceErrorBody | undefined> => {
  const text = await response.text().catch(() => '');
  if (!text) return;

  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' ? (body as QwenCloneVoiceErrorBody) : { message: text };
  } catch {
    return { message: text.slice(0, 500) };
  }
};

const readableMessage = (body?: QwenCloneVoiceErrorBody): string | undefined => {
  if (!body) return;
  if (typeof body.detail === 'string' && body.detail) return body.detail;
  if (Array.isArray(body.detail)) {
    const joined = body.detail
      .map((item) => (item && typeof item === 'object' ? (item as { msg?: string }).msg : ''))
      .filter(Boolean)
      .join('; ');
    if (joined) return joined;
  }
  if (typeof body.message === 'string' && body.message) return body.message;
  if (typeof body.error === 'string' && body.error) return body.error;
  if (body.error && typeof body.error === 'object' && typeof body.error.message === 'string') {
    return body.error.message;
  }
};

/**
 * Clones a voice against a Qwen3-TTS OpenAI-compatible worker (`POST /v1/voices/clone`).
 * The returned `voiceId` is used directly as `voice` in `POST /v1/audio/speech`.
 */
export async function cloneQwenVoice(
  payload: CloneVoicePayload,
  options: QwenCloneVoiceOptions,
): Promise<CloneVoiceResponse> {
  const { apiKey, provider } = options;
  const endpoint = resolveQwenCloneVoiceURL(options.baseURL);

  try {
    const { blob, fileName } = toCloneVoiceAudioBlob(
      payload.audio,
      payload.fileName,
      payload.mimeType,
    );
    const title = payload.name.trim();
    const logicalModel = payload.model?.trim() || QWEN_DEFAULT_CLONE_MODEL;
    const previewText = payload.text?.trim();

    const form = new FormData();
    form.append('file', blob, fileName);
    form.append('name', title);
    if (previewText) form.append('text', previewText);
    if (payload.voiceId?.trim()) form.append('voice_id', payload.voiceId.trim());
    if (payload.removeBackgroundNoise !== undefined) {
      form.append('remove_background_noise', String(payload.removeBackgroundNoise));
    }
    if (payload.normalizeVolume !== undefined) {
      form.append('normalize_volume', String(payload.normalizeVolume));
    }

    log('cloning Qwen3-TTS voice: name=%s fileName=%s bytes=%d', title, fileName, blob.size);

    const response = await fetch(endpoint, {
      body: form,
      headers: {
        ...options.headers,
        Authorization: `Bearer ${apiKey}`,
      },
      method: 'POST',
      signal: options.signal,
    });

    if (!response.ok) {
      const errorBody = await readErrorBody(response);
      const reason = readableMessage(errorBody) || response.statusText || 'request failed';

      throw new QwenCloneVoiceError(
        `Qwen3-TTS API error (${response.status}): ${reason}`,
        HTTP_ERROR_TYPES[response.status] ?? AgentRuntimeErrorType.ProviderBizError,
        { detail: errorBody, status: response.status },
      );
    }

    const data = (await response.json()) as QwenCloneVoiceApiResponse;
    const voiceId = data.voice_id?.trim();
    if (!voiceId) {
      throw new QwenCloneVoiceError(
        'Qwen3-TTS returned no voice_id',
        AgentRuntimeErrorType.ProviderBizError,
      );
    }

    let usage: CloneVoiceResponse['usage'];
    if (previewText) {
      const pricing = await getModelPricing(logicalModel, provider, options.pricingContext);
      usage = convertTextToSpeechUsage(previewText, pricing);
      await options.onUsage?.(usage);
    }

    log('Qwen3-TTS voice ready: id=%s', voiceId);

    return {
      ...(data.demo_audio ? { demoAudio: data.demo_audio } : {}),
      model: data.model?.trim() || logicalModel,
      name: data.name?.trim() || title,
      ...(usage ? { usage } : {}),
      voiceId,
    };
  } catch (error) {
    log('cloneQwenVoice error: %O', error);

    if ((error as Error)?.name === 'AbortError') throw error;

    const errorType =
      error instanceof QwenCloneVoiceError
        ? error.errorType
        : AgentRuntimeErrorType.ProviderBizError;

    throw AgentRuntimeError.chat({
      error: {
        message: (error as Error)?.message ?? String(error),
        ...(error instanceof QwenCloneVoiceError ? error.detail : undefined),
      },
      errorType,
      provider,
    } satisfies ChatCompletionErrorPayload);
  }
}
