import { AgentRuntimeErrorType } from '@lobechat/types';
import createDebug from 'debug';

import {
  convertTextToSpeechUsage,
  countMiniMaxSpeechCharacters,
} from '../../core/usageConverters/tts';
import type { ILobeAgentRuntimeErrorType } from '../../types/error';
import type { CloneVoiceOptions, CloneVoicePayload, CloneVoiceResponse } from '../../types/tts';
import { toCloneVoiceAudioBlob } from '../../types/tts';
import type { ChatCompletionErrorPayload } from '../../types/type';
import { AgentRuntimeError } from '../../utils/createError';
import { getModelPricing } from '../../utils/getModelPricing';
import type { ModelIdMappingOptions } from '../../utils/modelIdMapping';
import { resolveMappedModelId } from '../../utils/modelIdMapping';

const log = createDebug('lobe-tts:minimax:clone');

export const MINIMAX_DEFAULT_CLONE_MODEL = 'speech-2.8-turbo';

export interface MiniMaxCloneVoiceOptions extends ModelIdMappingOptions, CloneVoiceOptions {
  apiKey: string;
  /** OpenAI-style API root, e.g. `https://api.minimaxi.com/v1` or `https://api.minimax.io/v1`. */
  baseURL: string;
  /** Provider id used for error payloads. */
  provider: string;
}

const MINIMAX_CLONE_ERROR_TYPES: Record<number, ILobeAgentRuntimeErrorType> = {
  1002: AgentRuntimeErrorType.RateLimitExceeded,
  1004: AgentRuntimeErrorType.InvalidProviderAPIKey,
  1008: AgentRuntimeErrorType.InsufficientQuota,
  1045: AgentRuntimeErrorType.RateLimitExceeded,
  2045: AgentRuntimeErrorType.RateLimitExceeded,
  2049: AgentRuntimeErrorType.InvalidProviderAPIKey,
  2053: AgentRuntimeErrorType.InsufficientQuota,
  2056: AgentRuntimeErrorType.InsufficientQuota,
  2062: AgentRuntimeErrorType.RateLimitExceeded,
  2067: AgentRuntimeErrorType.InsufficientQuota,
};

const HTTP_ERROR_TYPES: Record<number, ILobeAgentRuntimeErrorType> = {
  401: AgentRuntimeErrorType.InvalidProviderAPIKey,
  403: AgentRuntimeErrorType.PermissionDenied,
  429: AgentRuntimeErrorType.RateLimitExceeded,
};

interface MiniMaxBaseResp {
  status_code: number;
  status_msg?: string;
}

interface MiniMaxFileUploadResponse {
  base_resp?: MiniMaxBaseResp;
  file?: {
    bytes?: number;
    file_id?: number | string;
    filename?: string;
  };
  trace_id?: string;
}

interface MiniMaxVoiceCloneResponse {
  base_resp?: MiniMaxBaseResp;
  demo_audio?: string;
  trace_id?: string;
}

class MiniMaxCloneVoiceError extends Error {
  constructor(
    message: string,
    readonly errorType: ILobeAgentRuntimeErrorType,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

const getErrorType = (statusCode: number): ILobeAgentRuntimeErrorType =>
  MINIMAX_CLONE_ERROR_TYPES[statusCode] ?? AgentRuntimeErrorType.ProviderBizError;

const trimTrailingSlashes = (value: string) => {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end--;
  return value.slice(0, end);
};

/**
 * MiniMax custom `voice_id` requirements: 8-256 chars, starts with an ASCII letter,
 * contains both letters and digits, allows `-` and `_`, and cannot end with `-` or `_`.
 * @see https://platform.minimax.io/docs/api-reference/voice-cloning-clone
 */
export const isValidMiniMaxVoiceId = (voiceId: string): boolean =>
  voiceId.length >= 8 &&
  voiceId.length <= 256 &&
  /^[A-Za-z][A-Za-z\d_-]*[A-Za-z\d]$/.test(voiceId) &&
  /\d/.test(voiceId);

export const generateMiniMaxVoiceId = (): string =>
  `lobe0_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

const readJsonBody = async <T>(response: Response): Promise<T | undefined> => {
  try {
    return (await response.json()) as T;
  } catch {
    return undefined;
  }
};

const assertMiniMaxOk = (
  response: Response,
  body: { base_resp?: MiniMaxBaseResp; trace_id?: string } | undefined,
  step: string,
) => {
  if (!response.ok) {
    const statusCode = body?.base_resp?.status_code;
    throw new MiniMaxCloneVoiceError(
      `MiniMax ${step} error (${response.status}): ${body?.base_resp?.status_msg || response.statusText}`,
      HTTP_ERROR_TYPES[response.status] ??
        (statusCode ? getErrorType(statusCode) : undefined) ??
        AgentRuntimeErrorType.ProviderBizError,
      { base_resp: body?.base_resp, status: response.status, trace_id: body?.trace_id },
    );
  }

  const baseResp = body?.base_resp;
  if (baseResp && baseResp.status_code !== 0) {
    throw new MiniMaxCloneVoiceError(
      `MiniMax ${step} error: ${baseResp.status_msg || baseResp.status_code}`,
      getErrorType(baseResp.status_code),
      { base_resp: baseResp, trace_id: body?.trace_id },
    );
  }
};

/**
 * Clone a voice on MiniMax:
 * 1. `POST /v1/files/upload` (`purpose=voice_clone`, mp3/m4a/wav, 10s-5min, <=20MB) -> `file_id`
 * 2. `POST /v1/voice_clone` (`{ file_id, voice_id, ... }`) -> registers `voice_id` for `t2a_v2`
 * @see https://platform.minimax.io/docs/api-reference/voice-cloning-clone
 */
export async function cloneMiniMaxVoice(
  payload: CloneVoicePayload,
  options: MiniMaxCloneVoiceOptions,
): Promise<CloneVoiceResponse> {
  const { apiKey, provider } = options;
  const root = trimTrailingSlashes(options.baseURL);

  try {
    const voiceId = payload.voiceId?.trim() || generateMiniMaxVoiceId();
    if (!isValidMiniMaxVoiceId(voiceId)) {
      throw new MiniMaxCloneVoiceError(
        'MiniMax voiceId must be 8-256 characters, start with a letter, include letters and digits, and not end with "-" or "_".',
        AgentRuntimeErrorType.ProviderBizError,
      );
    }

    const { blob, fileName } = toCloneVoiceAudioBlob(
      payload.audio,
      payload.fileName,
      payload.mimeType,
    );
    const form = new FormData();
    form.append('purpose', 'voice_clone');
    form.append('file', blob, fileName);

    log('uploading voice_clone audio: fileName=%s bytes=%d', fileName, blob.size);

    const uploadResponse = await fetch(`${root}/files/upload`, {
      body: form,
      headers: {
        ...options.headers,
        Authorization: `Bearer ${apiKey}`,
      },
      method: 'POST',
      signal: options.signal,
    });

    const uploadBody = await readJsonBody<MiniMaxFileUploadResponse>(uploadResponse);
    assertMiniMaxOk(uploadResponse, uploadBody, 'file upload');

    const fileId = uploadBody?.file?.file_id;
    if (fileId === undefined || fileId === null || fileId === '') {
      throw new MiniMaxCloneVoiceError(
        'MiniMax file upload returned no file_id',
        AgentRuntimeErrorType.ProviderBizError,
        { trace_id: uploadBody?.trace_id },
      );
    }

    const logicalModel = payload.model?.trim() || MINIMAX_DEFAULT_CLONE_MODEL;
    const requestModel = resolveMappedModelId(logicalModel, options);
    const previewText = payload.text?.trim();

    const cloneRequestBody: Record<string, unknown> = {
      file_id: fileId,
      voice_id: voiceId,
      ...(payload.removeBackgroundNoise !== undefined
        ? { need_noise_reduction: payload.removeBackgroundNoise }
        : {}),
      ...(payload.normalizeVolume !== undefined
        ? { need_volume_normalization: payload.normalizeVolume }
        : {}),
      ...(previewText ? { model: requestModel, text: previewText } : {}),
    };

    log('creating voice clone: voiceId=%s fileId=%s', voiceId, fileId);

    const cloneResponse = await fetch(`${root}/voice_clone`, {
      body: JSON.stringify(cloneRequestBody),
      headers: {
        ...options.headers,
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal: options.signal,
    });

    const cloneBody = await readJsonBody<MiniMaxVoiceCloneResponse>(cloneResponse);
    assertMiniMaxOk(cloneResponse, cloneBody, 'voice clone');

    log('voice clone ready: voiceId=%s trace_id=%s', voiceId, cloneBody?.trace_id);

    let usage: CloneVoiceResponse['usage'];
    if (previewText) {
      const pricing = await getModelPricing(logicalModel, provider, options.pricingContext);
      usage = convertTextToSpeechUsage(previewText, pricing, {
        inputCharacters: countMiniMaxSpeechCharacters(previewText),
      });
      await options.onUsage?.(usage);
    }

    return {
      ...(cloneBody?.demo_audio ? { demoAudio: cloneBody.demo_audio } : {}),
      model: logicalModel,
      name: payload.name.trim(),
      ...(usage ? { usage } : {}),
      voiceId,
    };
  } catch (error) {
    log('cloneMiniMaxVoice error: %O', error);

    if ((error as Error)?.name === 'AbortError') throw error;

    const errorType =
      error instanceof MiniMaxCloneVoiceError
        ? error.errorType
        : AgentRuntimeErrorType.ProviderBizError;

    throw AgentRuntimeError.chat({
      error: {
        message: (error as Error)?.message ?? String(error),
        ...(error instanceof MiniMaxCloneVoiceError ? error.detail : undefined),
      },
      errorType,
      provider,
    } satisfies ChatCompletionErrorPayload);
  }
}
