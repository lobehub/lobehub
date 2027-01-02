import { AgentRuntimeErrorType } from '@lobechat/types';
import createDebug from 'debug';

import {
  convertTextToSpeechUsage,
  isQwenOmniRealtimeCloneModel,
} from '../../core/usageConverters/tts';
import type { ILobeAgentRuntimeErrorType } from '../../types/error';
import type { CloneVoiceOptions, CloneVoicePayload, CloneVoiceResponse } from '../../types/tts';
import { toCloneVoiceAudioBlob } from '../../types/tts';
import type { ChatCompletionErrorPayload } from '../../types/type';
import { rewriteBaseURLPath } from '../../utils/baseURL';
import { AgentRuntimeError } from '../../utils/createError';
import { getModelPricing } from '../../utils/getModelPricing';
import { type ModelIdMappingOptions, resolveMappedModelId } from '../../utils/modelIdMapping';

const log = createDebug('lobe-tts:qwen:clone');

export const QWEN_DEFAULT_CLONE_MODEL = 'qwen3-tts-1.7b';
export const QWEN_VOICE_ENROLLMENT_MODEL = 'qwen-voice-enrollment';

const DASHSCOPE_DEFAULT_ORIGIN = 'https://dashscope.aliyuncs.com';
const DASHSCOPE_CUSTOMIZATION_PATH = '/api/v1/services/audio/tts/customization';
const DASHSCOPE_BASE_SUFFIX =
  /(?:\/compatible-mode\/v1|\/api\/v1(?:\/services\/audio\/tts\/customization)?|\/v1)\/?$/i;
const PREFERRED_NAME_MAX_LENGTH = 16;

export interface QwenCloneVoiceOptions extends CloneVoiceOptions, ModelIdMappingOptions {
  apiKey: string;
  /**
   * OpenAI-compatible worker base URL (for `qwen3-tts-*`) or DashScope base URL
   * (e.g. `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` for Omni Realtime enrollment).
   */
  baseURL: string;
  /** Provider id used for pricing lookup and error payloads. */
  provider: string;
}

export interface DeleteQwenEnrolledVoiceOptions {
  apiKey: string;
  baseURL: string;
  headers?: Record<string, string>;
  provider?: string;
  signal?: AbortSignal;
  voiceId: string;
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

interface DashScopeEnrollmentApiResponse {
  code?: string;
  message?: string;
  output?: {
    voice?: string;
  };
  request_id?: string;
}

interface QwenCloneVoiceErrorBody {
  code?: string;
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

/**
 * Resolves DashScope's native voice-enrollment endpoint (`/api/v1/services/audio/tts/customization`)
 * from either an OpenAI-compatible baseURL (`/compatible-mode/v1`) or a bare DashScope origin,
 * preserving the host via `rewriteBaseURLPath`.
 */
export const resolveDashScopeVoiceCustomizationURL = (baseURL: string): string => {
  const trimmed = baseURL.trim();
  if (!trimmed) return `${DASHSCOPE_DEFAULT_ORIGIN}${DASHSCOPE_CUSTOMIZATION_PATH}`;

  return rewriteBaseURLPath(trimmed, (path) => {
    const stripped = trimTrailingSlashes(path.replace(DASHSCOPE_BASE_SUFFIX, ''));
    return `${stripped}${DASHSCOPE_CUSTOMIZATION_PATH}`;
  });
};

/**
 * Normalizes a human-readable voice title to DashScope's `preferred_name` constraint
 * (ASCII letters/digits/underscores, starting with a letter, up to 16 chars).
 */
export const sanitizeDashScopePreferredName = (name: string): string => {
  const cleaned = name
    .trim()
    .replaceAll(/[^\dA-Za-z_]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .toLowerCase();
  if (!cleaned) return 'lobevoice';
  const safe = /^\d/.test(cleaned) ? `v_${cleaned}` : cleaned;
  return safe.slice(0, PREFERRED_NAME_MAX_LENGTH);
};

const toBase64 = (bytes: Uint8Array): string => {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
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
  if (typeof body.code === 'string' && body.code) return body.code;
};

const mapDashScopeErrorType = (
  status: number,
  body?: QwenCloneVoiceErrorBody,
): ILobeAgentRuntimeErrorType => {
  if (HTTP_ERROR_TYPES[status]) return HTTP_ERROR_TYPES[status];
  const code = body?.code ?? '';
  if (/invalidapikey|unauthorized/i.test(code)) return AgentRuntimeErrorType.InvalidProviderAPIKey;
  if (/accessdenied|forbidden/i.test(code)) return AgentRuntimeErrorType.PermissionDenied;
  if (/throttl|ratelimit/i.test(code)) return AgentRuntimeErrorType.RateLimitExceeded;
  return AgentRuntimeErrorType.ProviderBizError;
};

async function cloneDashScopeEnrolledVoice(
  payload: CloneVoicePayload,
  logicalModel: string,
  options: QwenCloneVoiceOptions,
): Promise<CloneVoiceResponse> {
  const { apiKey } = options;
  const endpoint = resolveDashScopeVoiceCustomizationURL(options.baseURL);
  const title = payload.name.trim();
  const mappedModel = resolveMappedModelId(logicalModel, options);
  const targetModel = mappedModel.replace(/^qwen\//i, '');
  const { mimeType } = toCloneVoiceAudioBlob(payload.audio, payload.fileName, payload.mimeType);
  const bytes = payload.audio instanceof Uint8Array ? payload.audio : new Uint8Array(payload.audio);
  const dataUri = `data:${mimeType};base64,${toBase64(bytes)}`;
  const preferredName = sanitizeDashScopePreferredName(title);

  log(
    'enrolling DashScope realtime voice: target=%s preferredName=%s mime=%s bytes=%d',
    targetModel,
    preferredName,
    mimeType,
    bytes.byteLength,
  );

  const response = await fetch(endpoint, {
    body: JSON.stringify({
      input: {
        action: 'create',
        audio: { data: dataUri },
        preferred_name: preferredName,
        target_model: targetModel,
      },
      model: QWEN_VOICE_ENROLLMENT_MODEL,
    }),
    headers: {
      ...options.headers,
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
    signal: options.signal,
  });

  if (!response.ok) {
    const errorBody = await readErrorBody(response);
    const reason = readableMessage(errorBody) || response.statusText || 'request failed';

    throw new QwenCloneVoiceError(
      `DashScope voice enrollment error (${response.status}): ${reason}`,
      mapDashScopeErrorType(response.status, errorBody),
      { detail: errorBody, status: response.status },
    );
  }

  const data = (await response.json()) as DashScopeEnrollmentApiResponse;
  const voiceId = data.output?.voice?.trim();
  if (!voiceId) {
    throw new QwenCloneVoiceError(
      'DashScope voice enrollment returned no voice id',
      AgentRuntimeErrorType.ProviderBizError,
      { detail: data },
    );
  }

  log('DashScope realtime voice ready: id=%s target=%s', voiceId, targetModel);

  return {
    model: logicalModel,
    name: title,
    voiceId,
  };
}

/**
 * Deletes an enrolled voice on DashScope (`qwen-voice-enrollment`, `action: "delete"`).
 */
export async function deleteQwenEnrolledVoice(
  options: DeleteQwenEnrolledVoiceOptions,
): Promise<void> {
  const endpoint = resolveDashScopeVoiceCustomizationURL(options.baseURL);
  const provider = options.provider ?? 'qwen';

  try {
    const response = await fetch(endpoint, {
      body: JSON.stringify({
        input: {
          action: 'delete',
          voice: options.voiceId,
        },
        model: QWEN_VOICE_ENROLLMENT_MODEL,
      }),
      headers: {
        ...options.headers,
        'Authorization': `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal: options.signal,
    });

    if (!response.ok) {
      const errorBody = await readErrorBody(response);
      const reason = readableMessage(errorBody) || response.statusText || 'request failed';

      throw new QwenCloneVoiceError(
        `DashScope voice delete error (${response.status}): ${reason}`,
        mapDashScopeErrorType(response.status, errorBody),
        { detail: errorBody, status: response.status },
      );
    }
  } catch (error) {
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

/**
 * Clones a voice either via DashScope native `qwen-voice-enrollment` (for Omni Realtime models
 * like `qwen3.8-omni-flash-realtime`) or against a Qwen3-TTS OpenAI-compatible worker
 * (`POST /v1/voices/clone` for `qwen3-tts-1.7b`).
 */
export async function cloneQwenVoice(
  payload: CloneVoicePayload,
  options: QwenCloneVoiceOptions,
): Promise<CloneVoiceResponse> {
  const { apiKey, provider } = options;
  const logicalModel = payload.model?.trim() || QWEN_DEFAULT_CLONE_MODEL;

  try {
    if (isQwenOmniRealtimeCloneModel(logicalModel)) {
      return await cloneDashScopeEnrolledVoice(payload, logicalModel, options);
    }

    const endpoint = resolveQwenCloneVoiceURL(options.baseURL);
    const { blob, fileName } = toCloneVoiceAudioBlob(
      payload.audio,
      payload.fileName,
      payload.mimeType,
    );
    const title = payload.name.trim();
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
