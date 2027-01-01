import { AgentRuntimeErrorType } from '@lobechat/types';
import createDebug from 'debug';

import type { ILobeAgentRuntimeErrorType } from '../../types/error';
import type { CloneVoiceOptions, CloneVoicePayload, CloneVoiceResponse } from '../../types/tts';
import { toCloneVoiceAudioBlob } from '../../types/tts';
import type { ChatCompletionErrorPayload } from '../../types/type';
import { AgentRuntimeError } from '../../utils/createError';
import { normalizeElevenLabsBaseURL } from './createSpeech';

const log = createDebug('lobe-tts:elevenlabs:clone');

export const ELEVENLABS_DEFAULT_CLONE_MODEL = 'eleven_v4';

export interface ElevenLabsCloneVoiceOptions extends CloneVoiceOptions {
  apiKey: string;
  /** API host, e.g. `https://api.elevenlabs.io`. */
  baseURL: string;
  /** Provider id used for error payloads. */
  provider: string;
}

const HTTP_ERROR_TYPES: Record<number, ILobeAgentRuntimeErrorType> = {
  401: AgentRuntimeErrorType.InvalidProviderAPIKey,
  402: AgentRuntimeErrorType.InsufficientQuota,
  403: AgentRuntimeErrorType.PermissionDenied,
  429: AgentRuntimeErrorType.RateLimitExceeded,
};

const DETAIL_STATUS_ERROR_TYPES: Record<string, ILobeAgentRuntimeErrorType> = {
  concurrent_limit_exceeded: AgentRuntimeErrorType.RateLimitExceeded,
  insufficient_credits: AgentRuntimeErrorType.InsufficientQuota,
  invalid_api_key: AgentRuntimeErrorType.InvalidProviderAPIKey,
  missing_permissions: AgentRuntimeErrorType.PermissionDenied,
  payment_required: AgentRuntimeErrorType.InsufficientQuota,
  quota_exceeded: AgentRuntimeErrorType.InsufficientQuota,
  rate_limit_exceeded: AgentRuntimeErrorType.RateLimitExceeded,
  system_busy: AgentRuntimeErrorType.RateLimitExceeded,
  too_many_concurrent_requests: AgentRuntimeErrorType.RateLimitExceeded,
  voice_limit_reached: AgentRuntimeErrorType.InsufficientQuota,
};

interface ElevenLabsAddVoiceResponse {
  voice_id?: string;
}

interface ElevenLabsErrorBody {
  detail?:
    | { code?: string; message?: string; status?: string }
    | { loc?: unknown[]; msg?: string; type?: string }[]
    | string;
}

class ElevenLabsCloneVoiceError extends Error {
  constructor(
    message: string,
    readonly errorType: ILobeAgentRuntimeErrorType,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

const readErrorBody = async (response: Response): Promise<ElevenLabsErrorBody | undefined> => {
  const text = await response.text().catch(() => '');
  if (!text) return;

  try {
    return JSON.parse(text) as ElevenLabsErrorBody;
  } catch {
    return { detail: text };
  }
};

const parseErrorDetail = (body?: ElevenLabsErrorBody): { codes: string[]; message?: string } => {
  const detail = body?.detail;
  if (!detail) return { codes: [] };
  if (typeof detail === 'string') return { codes: [], message: detail };

  if (Array.isArray(detail)) {
    const message = detail
      .map((item) => {
        const loc = Array.isArray(item.loc) ? item.loc.join('.') : undefined;
        return loc ? `${loc}: ${item.msg}` : item.msg;
      })
      .filter(Boolean)
      .join('; ');
    return { codes: [], message: message || undefined };
  }

  return {
    codes: [detail.status, detail.code].filter((value): value is string => !!value),
    message: detail.message,
  };
};

/**
 * Instant Voice Cloning on ElevenLabs via `POST /v1/voices/add` (multipart/form-data).
 * @see https://elevenlabs.io/docs/api-reference/voices/ivc/create
 */
export async function cloneElevenLabsVoice(
  payload: CloneVoicePayload,
  options: ElevenLabsCloneVoiceOptions,
): Promise<CloneVoiceResponse> {
  const { apiKey, provider } = options;
  const baseURL = normalizeElevenLabsBaseURL(options.baseURL);

  try {
    const { blob, fileName } = toCloneVoiceAudioBlob(
      payload.audio,
      payload.fileName,
      payload.mimeType,
    );
    const name = payload.name.trim();
    const form = new FormData();
    form.append('name', name);
    form.append('files', blob, fileName);

    const description = payload.description?.trim();
    if (description) form.append('description', description);
    if (payload.removeBackgroundNoise !== undefined) {
      form.append('remove_background_noise', String(payload.removeBackgroundNoise));
    }

    log('creating ElevenLabs voice clone: name=%s fileName=%s bytes=%d', name, fileName, blob.size);

    const response = await fetch(`${baseURL}/v1/voices/add`, {
      body: form,
      headers: {
        ...options.headers,
        'xi-api-key': apiKey,
      },
      method: 'POST',
      signal: options.signal,
    });

    if (!response.ok) {
      const errorBody = await readErrorBody(response);
      const { codes, message } = parseErrorDetail(errorBody);
      const reason = message || response.statusText || 'request failed';

      throw new ElevenLabsCloneVoiceError(
        `ElevenLabs API error (${response.status}): ${reason}`,
        codes.map((code) => DETAIL_STATUS_ERROR_TYPES[code]).find(Boolean) ??
          HTTP_ERROR_TYPES[response.status] ??
          AgentRuntimeErrorType.ProviderBizError,
        { detail: errorBody?.detail, status: response.status },
      );
    }

    const data = (await response.json()) as ElevenLabsAddVoiceResponse;
    if (!data.voice_id) {
      throw new ElevenLabsCloneVoiceError(
        'ElevenLabs returned no voice_id',
        AgentRuntimeErrorType.ProviderBizError,
      );
    }

    log('ElevenLabs voice clone ready: voiceId=%s', data.voice_id);

    return {
      model: payload.model?.trim() || ELEVENLABS_DEFAULT_CLONE_MODEL,
      name,
      voiceId: data.voice_id,
    };
  } catch (error) {
    log('cloneElevenLabsVoice error: %O', error);

    if ((error as Error)?.name === 'AbortError') throw error;

    const errorType =
      error instanceof ElevenLabsCloneVoiceError
        ? error.errorType
        : AgentRuntimeErrorType.ProviderBizError;

    throw AgentRuntimeError.chat({
      error: {
        message: (error as Error)?.message ?? String(error),
        ...(error instanceof ElevenLabsCloneVoiceError ? error.detail : undefined),
      },
      errorType,
      provider,
    } satisfies ChatCompletionErrorPayload);
  }
}
