import { AgentRuntimeErrorType } from '@lobechat/types';
import createDebug from 'debug';

import type { ILobeAgentRuntimeErrorType } from '../../types/error';
import type { CloneVoiceOptions, CloneVoicePayload, CloneVoiceResponse } from '../../types/tts';
import { toCloneVoiceAudioBlob } from '../../types/tts';
import type { ChatCompletionErrorPayload } from '../../types/type';
import { AgentRuntimeError } from '../../utils/createError';
import { normalizeFishAudioBaseURL } from './createSpeech';

const log = createDebug('lobe-tts:fishaudio:clone');

export const FISH_AUDIO_DEFAULT_CLONE_MODEL = 's2.1-pro';

export interface FishAudioCloneVoiceOptions extends CloneVoiceOptions {
  apiKey: string;
  /** API host, e.g. `https://api.fish.audio`. */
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

interface FishAudioModelResponse {
  _id?: string;
  id?: string;
  title?: string;
}

interface FishAudioErrorBody {
  detail?: unknown;
  message?: string;
  reason?: string;
}

class FishAudioCloneVoiceError extends Error {
  constructor(
    message: string,
    readonly errorType: ILobeAgentRuntimeErrorType,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

const readErrorBody = async (response: Response): Promise<FishAudioErrorBody | undefined> => {
  const text = await response.text().catch(() => '');
  if (!text) return;

  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' ? (body as FishAudioErrorBody) : { message: text };
  } catch {
    return { message: text.slice(0, 500) };
  }
};

const readableMessage = (body?: FishAudioErrorBody): string | undefined => {
  if (!body) return;
  if (typeof body.message === 'string' && body.message) return body.message;
  if (typeof body.detail === 'string' && body.detail) return body.detail;
  if (Array.isArray(body.detail)) {
    const message = body.detail
      .map((item) => (item && typeof item === 'object' ? (item as { msg?: string }).msg : ''))
      .filter(Boolean)
      .join('; ');
    return message || undefined;
  }
  if (typeof body.reason === 'string' && body.reason) return body.reason;
};

/**
 * Create a private instant voice model on Fish Audio via `POST /model` (multipart/form-data).
 * The returned `_id` is used directly as `reference_id` in `/v1/tts`.
 * @see https://docs.fish.audio/api-reference/endpoint/model/create-model
 */
export async function cloneFishAudioVoice(
  payload: CloneVoicePayload,
  options: FishAudioCloneVoiceOptions,
): Promise<CloneVoiceResponse> {
  const { apiKey, provider } = options;
  const baseURL = normalizeFishAudioBaseURL(options.baseURL);

  try {
    const { blob, fileName } = toCloneVoiceAudioBlob(
      payload.audio,
      payload.fileName,
      payload.mimeType,
    );
    const title = payload.name.trim();
    const form = new FormData();
    form.append('type', 'tts');
    form.append('title', title);
    form.append('train_mode', 'fast');
    form.append('visibility', 'private');
    form.append('voices', blob, fileName);

    const transcript = payload.text?.trim();
    if (transcript) form.append('texts', transcript);

    const description = payload.description?.trim();
    if (description) form.append('description', description);

    log(
      'creating Fish Audio voice model: title=%s fileName=%s bytes=%d',
      title,
      fileName,
      blob.size,
    );

    const response = await fetch(`${baseURL}/model`, {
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

      throw new FishAudioCloneVoiceError(
        `Fish Audio API error (${response.status}): ${reason}`,
        HTTP_ERROR_TYPES[response.status] ?? AgentRuntimeErrorType.ProviderBizError,
        { detail: errorBody, status: response.status },
      );
    }

    const data = (await response.json()) as FishAudioModelResponse;
    const voiceId = data._id || data.id;
    if (!voiceId) {
      throw new FishAudioCloneVoiceError(
        'Fish Audio returned no voice model id',
        AgentRuntimeErrorType.ProviderBizError,
      );
    }

    log('Fish Audio voice model ready: id=%s', voiceId);

    return {
      model: payload.model?.trim() || FISH_AUDIO_DEFAULT_CLONE_MODEL,
      name: data.title?.trim() || title,
      voiceId,
    };
  } catch (error) {
    log('cloneFishAudioVoice error: %O', error);

    if ((error as Error)?.name === 'AbortError') throw error;

    const errorType =
      error instanceof FishAudioCloneVoiceError
        ? error.errorType
        : AgentRuntimeErrorType.ProviderBizError;

    throw AgentRuntimeError.chat({
      error: {
        message: (error as Error)?.message ?? String(error),
        ...(error instanceof FishAudioCloneVoiceError ? error.detail : undefined),
      },
      errorType,
      provider,
    } satisfies ChatCompletionErrorPayload);
  }
}
