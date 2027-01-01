import type { FalClient } from '@fal-ai/client';
import { AgentRuntimeErrorType } from '@lobechat/types';
import debug from 'debug';
import type { TTSAudioFormat } from 'model-bank';
import { DEFAULT_TTS_AUDIO_FORMAT } from 'model-bank';

import {
  convertTextToSpeechUsage,
  countMiniMaxSpeechCharacters,
  isMiniMaxSpeechModel,
} from '../../core/usageConverters/tts';
import type { ILobeAgentRuntimeErrorType } from '../../types/error';
import type {
  CloneVoiceOptions,
  CloneVoicePayload,
  CloneVoiceResponse,
  TextToSpeechOptions,
  TextToSpeechPayload,
  TextToSpeechResponse,
} from '../../types/tts';
import { resolveTextToSpeechParams, toCloneVoiceAudioBlob } from '../../types/tts';
import type { ChatCompletionErrorPayload } from '../../types/type';
import { AgentRuntimeError } from '../../utils/createError';
import { getModelPricing } from '../../utils/getModelPricing';
import type { ModelIdMappingOptions } from '../../utils/modelIdMapping';
import { resolveMappedModelId } from '../../utils/modelIdMapping';
import { fetchResponseAddress } from '../../utils/responseAddress';
import { decodeMiniMaxHexAudio } from '../minimax/createSpeech';
import { getFalMusicErrorMessage, toFalMusicErrorType } from './createMusic';
import { resolveFalEndpointId } from './endpoint';

const log = debug('lobe-tts:fal');

export const FAL_MINIMAX_VOICE_CLONE_ENDPOINT = 'fal-ai/minimax/voice-clone';
export const FAL_DEFAULT_CLONE_MODEL = 'speech-2.8-turbo';

export type FalVoiceClonePreviewModel =
  'speech-01-hd' | 'speech-01-turbo' | 'speech-02-hd' | 'speech-02-turbo';

/**
 * Preview models accepted by `fal-ai/minimax/voice-clone`'s OpenAPI `model` enum.
 * @see https://fal.ai/models/fal-ai/minimax/voice-clone/api
 */
const FAL_VOICE_CLONE_PREVIEW_MODELS = new Set<FalVoiceClonePreviewModel>([
  'speech-01-hd',
  'speech-01-turbo',
  'speech-02-hd',
  'speech-02-turbo',
]);

/** Audio formats supported by fal's MiniMax `AudioSetting.format` enum. */
const FAL_MINIMAX_AUDIO_FORMATS: Partial<Record<TTSAudioFormat, string>> = {
  flac: 'flac',
  mp3: 'mp3',
  pcm: 'pcm',
};

const FAL_MINIMAX_LEGACY_SPEECH_PATTERN = /^fal-ai\/minimax\/speech-0[12]-/i;
const FAL_MINIMAX_SPEECH_ENDPOINT_PATTERN = /^(?:fal-ai\/)?minimax\/speech-/i;

export interface FalSpeechOptions extends ModelIdMappingOptions, TextToSpeechOptions {
  /** Provider id used for pricing lookup and error payloads (e.g. `fal` or `lobehub`). */
  provider: string;
}

export interface FalCloneVoiceOptions extends ModelIdMappingOptions, CloneVoiceOptions {
  /** Provider id used for pricing lookup and error payloads (e.g. `fal` or `lobehub`). */
  provider: string;
}

interface FalAudioFile {
  content_type?: string | null;
  file_name?: string | null;
  url?: string;
}

interface FalMiniMaxSpeechOutput {
  audio?: FalAudioFile | string | null;
  duration_ms?: number;
}

interface FalMiniMaxVoiceCloneOutput {
  audio?: FalAudioFile | null;
  custom_voice_id?: string;
}

class FalSpeechError extends Error {
  constructor(
    message: string,
    readonly errorType: ILobeAgentRuntimeErrorType,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const isFalMiniMaxSpeechModel = (model?: string): boolean => {
  if (!model) return false;
  const trimmed = model.trim();
  return (
    isMiniMaxSpeechModel(trimmed) ||
    FAL_MINIMAX_SPEECH_ENDPOINT_PATTERN.test(trimmed) ||
    trimmed.toLowerCase() === FAL_MINIMAX_VOICE_CLONE_ENDPOINT
  );
};

/**
 * Resolve a logical speech model id (e.g. `speech-2.8-turbo`) or explicit mapped id onto
 * its fal endpoint id (e.g. `fal-ai/minimax/speech-2.8-turbo`).
 */
export const resolveFalSpeechEndpoint = (
  model: string,
  mappingOptions?: ModelIdMappingOptions,
): string => {
  const mapped = resolveMappedModelId(model, mappingOptions)
    .trim()
    .replaceAll(/^\/+|\/+$/g, '');

  if (/^speech-/i.test(mapped)) return `fal-ai/minimax/${mapped}`;
  if (/^minimax\/speech-/i.test(mapped)) return `fal-ai/${mapped}`;

  return resolveFalEndpointId(mapped);
};

/**
 * `fal-ai/minimax/voice-clone` only accepts `speech-01-*` / `speech-02-*` for its optional
 * preview clip even when the cloned `custom_voice_id` will be used with `speech-2.8-*`.
 */
export const resolveFalVoiceClonePreviewModel = (model: string): FalVoiceClonePreviewModel => {
  const normalized = model.trim().toLowerCase();
  const bare = normalized.includes('/') ? normalized.split('/').at(-1)! : normalized;

  if (FAL_VOICE_CLONE_PREVIEW_MODELS.has(bare as FalVoiceClonePreviewModel)) {
    return bare as FalVoiceClonePreviewModel;
  }

  return bare.includes('turbo') ? 'speech-02-turbo' : 'speech-02-hd';
};

/**
 * Map a provider-neutral TTS payload onto a fal MiniMax speech endpoint input.
 * - `speech-2.8-*` expects `prompt`
 * - `speech-01-*` / `speech-02-*` expect `text`
 * @see https://fal.ai/models/fal-ai/minimax/speech-2.8-turbo/api
 */
export const buildFalMiniMaxSpeechInput = (
  payload: TextToSpeechPayload,
  endpoint: string,
): { format: TTSAudioFormat; input: Record<string, unknown> } => {
  const params = resolveTextToSpeechParams(payload);
  const format = params.format ?? DEFAULT_TTS_AUDIO_FORMAT;
  const falFormat = FAL_MINIMAX_AUDIO_FORMATS[format];

  if (!falFormat) {
    throw new FalSpeechError(
      `fal MiniMax speech does not support the "${format}" format`,
      AgentRuntimeErrorType.ProviderBizError,
    );
  }

  const textField = FAL_MINIMAX_LEGACY_SPEECH_PATTERN.test(endpoint) ? 'text' : 'prompt';

  return {
    format,
    input: {
      [textField]: payload.input,
      audio_setting: {
        channel: 1,
        format: falFormat,
        ...(params.sampleRate !== undefined && { sample_rate: params.sampleRate }),
      },
      output_format: 'url',
      voice_setting: {
        voice_id: payload.voice,
        ...(params.speed !== undefined && { speed: params.speed }),
        ...(params.volume !== undefined && { vol: params.volume }),
        ...(params.pitch !== undefined && { pitch: params.pitch }),
        ...(params.emotion && { emotion: params.emotion }),
      },
    },
  };
};

const toFalSpeechRuntimeError = (
  error: unknown,
  provider: string,
  endpoint: string,
): ChatCompletionErrorPayload => {
  if (error instanceof FalSpeechError) {
    return AgentRuntimeError.chat({
      error: { message: error.message, ...error.detail },
      errorType: error.errorType,
      provider,
    });
  }

  const status =
    error instanceof Error && 'status' in error && typeof (error as any).status === 'number'
      ? ((error as any).status as number)
      : undefined;
  const body = error instanceof Error && 'body' in error ? (error as any).body : undefined;
  const errorType =
    status !== undefined
      ? toFalMusicErrorType(status, body)
      : AgentRuntimeErrorType.ProviderBizError;
  const fallback = error instanceof Error ? error.message : String(error);
  const message = getFalMusicErrorMessage(body, fallback);

  return AgentRuntimeError.chat({
    error: {
      ...(body !== undefined ? { body } : {}),
      endpoint,
      message,
      ...(status !== undefined ? { status } : {}),
    },
    errorType,
    provider,
  });
};

const fetchAudioBytes = async (url: string, signal?: AbortSignal): Promise<ArrayBuffer> => {
  const response = await fetchResponseAddress(url, { signal });
  if (!response.ok) {
    throw new FalSpeechError(
      `Failed to download fal audio (${response.status}): ${response.statusText}`,
      AgentRuntimeErrorType.ProviderBizError,
      { status: response.status, url },
    );
  }
  return response.arrayBuffer();
};

const extractFalAudioBuffer = async (
  audio: FalMiniMaxSpeechOutput['audio'],
  signal?: AbortSignal,
): Promise<ArrayBuffer> => {
  if (typeof audio === 'string' && audio.trim()) {
    if (audio.startsWith('http://') || audio.startsWith('https://')) {
      return fetchAudioBytes(audio, signal);
    }
    return decodeMiniMaxHexAudio(audio);
  }

  if (audio && typeof audio === 'object' && typeof audio.url === 'string' && audio.url.trim()) {
    return fetchAudioBytes(audio.url, signal);
  }

  throw new FalSpeechError(
    'fal returned no synthesized audio',
    AgentRuntimeErrorType.ProviderBizError,
  );
};

/**
 * Synthesize speech through a fal-hosted MiniMax TTS endpoint (`fal-ai/minimax/speech-*`).
 */
export async function createFalSpeech(
  client: FalClient,
  payload: TextToSpeechPayload,
  options: FalSpeechOptions,
): Promise<TextToSpeechResponse> {
  const { provider } = options;
  const endpoint = resolveFalSpeechEndpoint(payload.model, options);

  let result: TextToSpeechResponse;
  try {
    const { format, input } = buildFalMiniMaxSpeechInput(payload, endpoint);
    const pricing = await getModelPricing(payload.model, provider, options.pricingContext);

    log('subscribing fal speech endpoint=%s voice=%s format=%s', endpoint, payload.voice, format);

    const { data } = await client.subscribe(endpoint, {
      abortSignal: options.signal,
      input,
    });
    const output = (data ?? {}) as FalMiniMaxSpeechOutput;
    const audio = await extractFalAudioBuffer(output.audio, options.signal);

    const usage = convertTextToSpeechUsage(payload.input, pricing, {
      inputCharacters: countMiniMaxSpeechCharacters(payload.input),
    });

    log(
      'fal speech done: endpoint=%s bytes=%d durationMs=%s',
      endpoint,
      audio.byteLength,
      output.duration_ms,
    );

    result = { audio, format, usage };
  } catch (error) {
    log('createFalSpeech error: %O', error);
    if ((error as Error)?.name === 'AbortError') throw error;
    throw toFalSpeechRuntimeError(error, provider, endpoint);
  }

  await options.onUsage?.(result.usage!);

  return result;
}

/**
 * Clone a voice through `fal-ai/minimax/voice-clone`:
 * 1. Upload the reference audio clip to fal temporary storage (`expiresIn: '1h'`).
 * 2. Subscribe to `fal-ai/minimax/voice-clone` and return `custom_voice_id` (+ optional preview audio).
 * @see https://fal.ai/models/fal-ai/minimax/voice-clone/api
 */
export async function cloneFalVoice(
  client: FalClient,
  payload: CloneVoicePayload,
  options: FalCloneVoiceOptions,
): Promise<CloneVoiceResponse> {
  const { provider } = options;
  const logicalModel = payload.model?.trim() || FAL_DEFAULT_CLONE_MODEL;
  const mappedModel = resolveMappedModelId(logicalModel, options);

  if (!isFalMiniMaxSpeechModel(logicalModel) && !isFalMiniMaxSpeechModel(mappedModel)) {
    throw AgentRuntimeError.chat({
      error: new Error(`fal voice cloning does not support model ${logicalModel}`),
      errorType: AgentRuntimeErrorType.CapabilityNotSupported,
      provider,
    });
  }

  try {
    const { blob, fileName, mimeType } = toCloneVoiceAudioBlob(
      payload.audio,
      payload.fileName,
      payload.mimeType,
    );
    const file = new File([blob], fileName, { type: mimeType });

    log('uploading reference audio to fal storage: fileName=%s bytes=%d', fileName, blob.size);
    const audioUrl = await client.storage.upload(file, {
      lifecycle: { expiresIn: '1h' },
    });

    const previewText = payload.text?.trim();
    // Pass null explicitly when no preview was requested: fal's OpenAPI schema accepts null and
    // otherwise defaults `text` to an English sample string, generating an unwanted preview clip.
    const input = {
      audio_url: audioUrl,
      text: (previewText || null) as unknown as string,
      ...(previewText ? { model: resolveFalVoiceClonePreviewModel(logicalModel) } : {}),
    };

    log('subscribing fal voice clone: model=%s hasPreview=%s', logicalModel, Boolean(previewText));

    const { data } = await client.subscribe(FAL_MINIMAX_VOICE_CLONE_ENDPOINT, {
      abortSignal: options.signal,
      input,
    });
    const output = (data ?? {}) as FalMiniMaxVoiceCloneOutput;
    const voiceId = output.custom_voice_id?.trim();

    if (!voiceId) {
      throw new FalSpeechError(
        'fal voice clone returned no custom_voice_id',
        AgentRuntimeErrorType.ProviderBizError,
      );
    }

    let usage: CloneVoiceResponse['usage'];
    if (previewText) {
      const pricing = await getModelPricing(logicalModel, provider, options.pricingContext);
      usage = convertTextToSpeechUsage(previewText, pricing, {
        inputCharacters: countMiniMaxSpeechCharacters(previewText),
      });
      await options.onUsage?.(usage);
    }

    const demoAudio = output.audio?.url?.trim() || undefined;

    log('fal voice clone ready: voiceId=%s hasDemo=%s', voiceId, Boolean(demoAudio));

    return {
      ...(demoAudio ? { demoAudio } : {}),
      model: logicalModel,
      name: payload.name.trim(),
      ...(usage ? { usage } : {}),
      voiceId,
    };
  } catch (error) {
    log('cloneFalVoice error: %O', error);
    if ((error as Error)?.name === 'AbortError') throw error;
    throw toFalSpeechRuntimeError(error, provider, FAL_MINIMAX_VOICE_CLONE_ENDPOINT);
  }
}
