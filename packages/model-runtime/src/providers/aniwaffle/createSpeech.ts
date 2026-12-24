import { AgentRuntimeErrorType } from '@lobechat/types';
import createDebug from 'debug';
import type { TTSAudioFormat } from 'model-bank';
import { ANIWAFFLE_DEFAULT_VOICE_ID, ANIWAFFLE_VOICE_IDS, validateTTSParams } from 'model-bank';
import aniwaffleModels from 'model-bank/aniwaffle';

import { readProviderReportedCost } from '../../core/streams/providerReportedCost';
import {
  convertTextToSpeechUsage,
  countTextToSpeechCharacters,
} from '../../core/usageConverters/tts';
import type { ILobeAgentRuntimeErrorType } from '../../types/error';
import type {
  TextToSpeechOptions,
  TextToSpeechPayload,
  TextToSpeechResponse,
} from '../../types/tts';
import { resolveTextToSpeechParams } from '../../types/tts';
import type { ChatCompletionErrorPayload } from '../../types/type';
import { AgentRuntimeError } from '../../utils/createError';
import { getModelPricing } from '../../utils/getModelPricing';
import type { ModelIdMappingOptions } from '../../utils/modelIdMapping';
import { resolveMappedModelId } from '../../utils/modelIdMapping';
import { encodeMp3, encodeWav, toArrayBuffer } from '../google/speechAudio';
import { buildAniwaffleText } from './speechText';

const log = createDebug('lobe-tts:aniwaffle');

export const DEFAULT_ANIWAFFLE_BASE_URL = 'https://aniwaffle.com';

/**
 * The TTS service applies the same cap to the ids it knows. The runtime repeats it for direct
 * calls and routed aliases, because the whole audio comes back in one response.
 */
export const ANIWAFFLE_MAX_INPUT_CHARACTERS = 4096;

/** Formats this runtime can return, also for a model id that has no card. */
const FORMATS = new Set<string>(['aac', 'mp3', 'pcm', 'wav'] satisfies TTSAudioFormat[]);

/** PCM rate when none is requested. 44100 and 48000 also work on every Aniwaffle plan. */
const DEFAULT_SAMPLE_RATE = 24_000;

/** Returns two channels; the other models return one. */
const STEREO_MODEL = 'waffle:0.1-stereo-preview';

const SAMPLE_RATES = new Set([24_000, 44_100, 48_000]);

/** Bitrate of MP3 encoded from Waffle PCM, the same as Waffle's own AAC output. */
const MP3_KBPS = 128;

export interface AniwaffleSpeechOptions extends ModelIdMappingOptions, TextToSpeechOptions {
  apiKey: string;
  /** API host as `normalizeAniwaffleBaseURL` returns it, e.g. `https://jp.aniwaffle.com`. */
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

/** Thrown inside the request flow and unwrapped into a runtime error payload. */
class AniwaffleSpeechError extends Error {
  constructor(
    message: string,
    readonly errorType: ILobeAgentRuntimeErrorType,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Strip trailing `char`s with a linear scan (a `/x+$/` regex backtracks quadratically). */
const trimTrailing = (value: string, char: string) => {
  let end = value.length;
  while (end > 0 && value[end - 1] === char) end--;
  return value.slice(0, end);
};

/** Accepts the host with or without a trailing `/v1`, since users often paste either. */
export const normalizeAniwaffleBaseURL = (baseURL?: string | null) => {
  const url = trimTrailing(baseURL?.trim() || DEFAULT_ANIWAFFLE_BASE_URL, '/');
  return url.endsWith('/v1') ? url.slice(0, -3) : url;
};

/**
 * Map the standard TTS payload onto a `POST /v1/tts` request. `aac` is Waffle's own
 * `aac_44100_128`; `mp3`, `wav` and `pcm` request 16-bit PCM, 24 kHz unless `sampleRate`
 * says otherwise.
 * @see https://aniwaffle.com/docs/output-formats
 */
export const buildAniwaffleSpeechRequest = (
  payload: TextToSpeechPayload,
  requestModel: string,
): { body: Record<string, unknown>; format: TTSAudioFormat; sampleRate?: number } => {
  const params = resolveTextToSpeechParams(payload);

  const inputCharacters = countTextToSpeechCharacters(payload.input);
  if (inputCharacters > ANIWAFFLE_MAX_INPUT_CHARACTERS) {
    throw new AniwaffleSpeechError(
      `Aniwaffle speech input is ${inputCharacters} characters; the limit is ${ANIWAFFLE_MAX_INPUT_CHARACTERS} per request. Split the text into shorter requests.`,
      AgentRuntimeErrorType.ProviderBizError,
    );
  }

  if (params.format !== undefined && !FORMATS.has(params.format)) {
    throw new AniwaffleSpeechError(
      'Aniwaffle speech format must be aac, mp3, wav or pcm',
      AgentRuntimeErrorType.ProviderBizError,
    );
  }

  // The TTS service validates against the card of the id it was given; a mapped alias
  // matches none, so check the resolved model's card here.
  const card = aniwaffleModels.find((model) => model.id === requestModel);
  const issues = card?.parameters ? validateTTSParams(card.parameters, params) : [];
  if (issues.length > 0) {
    throw new AniwaffleSpeechError(
      `Aniwaffle ${requestModel}: ${issues.map(({ key, reason }) => `params.${key} ${reason}`).join('; ')}`,
      AgentRuntimeErrorType.ProviderBizError,
    );
  }

  if (params.sampleRate !== undefined && !SAMPLE_RATES.has(params.sampleRate)) {
    throw new AniwaffleSpeechError(
      'Aniwaffle speech sample rate must be 24000, 44100 or 48000',
      AgentRuntimeErrorType.ProviderBizError,
    );
  }

  const format = params.format ?? card?.parameters?.format?.default ?? 'mp3';
  if (format === 'aac' && params.sampleRate !== undefined && params.sampleRate !== 44_100) {
    throw new AniwaffleSpeechError(
      `Aniwaffle aac is always 44100 Hz; use mp3, wav or pcm for ${params.sampleRate} Hz`,
      AgentRuntimeErrorType.ProviderBizError,
    );
  }

  const sampleRate = format === 'aac' ? undefined : (params.sampleRate ?? DEFAULT_SAMPLE_RATE);
  const text = buildAniwaffleText(payload.input, params.emotion);
  if (!text) {
    throw new AniwaffleSpeechError(
      'Aniwaffle speech input is empty',
      AgentRuntimeErrorType.ProviderBizError,
    );
  }

  // A caller-omitted voice may have been filled from another vendor's default (e.g. a routed
  // alias without a static card gets `alloy`); use the Aniwaffle default instead.
  const voice =
    (payload.voiceIsDefault && !ANIWAFFLE_VOICE_IDS.has(payload.voice)
      ? undefined
      : payload.voice?.trim()) || ANIWAFFLE_DEFAULT_VOICE_ID;

  return {
    body: {
      model: requestModel,
      output_format: sampleRate ? `pcm_${sampleRate}` : 'aac_44100_128',
      text,
      voice_id: voice,
    },
    format,
    sampleRate,
  };
};

const isAbort = (error: unknown, signal?: AbortSignal) =>
  signal?.aborted || (error as Error | undefined)?.name === 'AbortError';

/** What upstream wrote, safe to show: no key, no control characters, a readable length. */
const safeText = (value: unknown, apiKey: string, limit: number) =>
  typeof value === 'string'
    ? value
        .replaceAll(apiKey, '[redacted]')
        .replaceAll(/\p{Cc}+/gu, ' ')
        .slice(0, limit) || undefined
    : undefined;

/**
 * Turn a failed `/v1/tts` response into a typed error. Only Aniwaffle's own error fields are
 * copied; a body from anything in between (an edge or a proxy) is not.
 */
const toSpeechError = async (
  response: Response,
  { apiKey, signal }: AniwaffleSpeechOptions,
): Promise<AniwaffleSpeechError> => {
  const { status } = response;

  let body: Record<string, unknown> | null | undefined;
  try {
    body = JSON.parse(await response.text());
  } catch (error) {
    if (isAbort(error, signal)) throw error;
    // Edge proxies answer 413 / 5xx in plain text.
  }

  const code = safeText(body?.code, apiKey, 100);
  const reason = code
    ? [code, safeText(body?.detail, apiKey, 500)].filter(Boolean).join(': ')
    : safeText(response.statusText, apiKey, 100) || 'request failed';

  return new AniwaffleSpeechError(
    `Aniwaffle API error (${status}): ${reason}`,
    HTTP_ERROR_TYPES[status] ?? AgentRuntimeErrorType.ProviderBizError,
    { code, request_id: code && safeText(body?.request_id, apiKey, 100), status },
  );
};

/**
 * Anything else that went wrong, usually the connection. Its own text can quote the request,
 * key included, so only the error code (`ECONNREFUSED`) is kept.
 */
const toUnexpectedError = (error: unknown) => {
  const { cause, code = cause?.code } = (error ?? {}) as {
    cause?: { code?: unknown };
    code?: unknown;
  };
  const known = typeof code === 'string' && /^[A-Z][A-Z_]{1,40}$/.test(code) ? code : undefined;

  return new AniwaffleSpeechError(
    `Aniwaffle request failed${known ? ` (${known})` : ''}`,
    AgentRuntimeErrorType.ProviderBizError,
    known ? { code: known } : undefined,
  );
};

/** The integration's name, unless the caller sends its own; header names ignore the case. */
const clientHeader = (headers: AniwaffleSpeechOptions['headers']) =>
  Object.keys(headers ?? {}).some((name) => name.toLowerCase() === 'x-aniwaffle-client')
    ? undefined
    : { 'X-Aniwaffle-Client': 'lobehub/1' };

/**
 * Refuse a 200 that says it holds something else than asked for: a page or JSON, or the other
 * of Waffle's two encodings, which would become noise in a valid file. Headers that a proxy
 * stripped say nothing, so they pass.
 */
const checkEncoding = (headers: Headers, encoding: 'aac' | 'pcm') => {
  const type = headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type && !type.startsWith('audio/')) {
    throw new AniwaffleSpeechError(
      'Aniwaffle returned something other than audio',
      AgentRuntimeErrorType.ProviderBizError,
    );
  }

  const types = encoding === 'aac' ? ['aac', 'aacp', 'x-aac'] : ['pcm', 'x-pcm'];
  const name = headers.get('x-audio-format')?.trim().toLowerCase();
  if ((type && !types.includes(type.slice(6))) || (name && !name.startsWith(encoding))) {
    throw new AniwaffleSpeechError(
      `Aniwaffle returned another audio format than the requested ${encoding}`,
      AgentRuntimeErrorType.ProviderBizError,
    );
  }
};

/**
 * Sample rate and channels of the PCM that was delivered: Aniwaffle's own headers, then the
 * content type (`audio/pcm;rate=48000;channels=2`), then what was asked for, since a proxy may
 * strip headers.
 */
const readPcmLayout = (headers: Headers, requestModel: string, requestedRate?: number) => {
  const type = headers.get('content-type') ?? '';
  const channels = headers.get('x-audio-channels') ?? /channels=(\d+)/i.exec(type)?.[1];
  const rate =
    /^pcm_(\d+)$/.exec(headers.get('x-audio-format') ?? '')?.[1] ?? /rate=(\d+)/i.exec(type)?.[1];

  return {
    channels: channels ? (channels === '2' ? 2 : 1) : requestModel === STEREO_MODEL ? 2 : 1,
    sampleRate: Number(rate) || requestedRate || DEFAULT_SAMPLE_RATE,
  };
};

/**
 * Synthesize speech with Aniwaffle's `POST /v1/tts`, which returns the audio bytes directly:
 * AAC as is, or 16-bit little-endian PCM that is wrapped in WAV or encoded to MP3 here.
 * @see https://aniwaffle.com/docs/api-tts
 */
export async function createAniwaffleSpeech(
  payload: TextToSpeechPayload,
  options: AniwaffleSpeechOptions,
): Promise<TextToSpeechResponse> {
  const { provider } = options;
  const apiKey = options.apiKey.trim();
  const requestModel = resolveMappedModelId(payload.model, options);

  let result: TextToSpeechResponse;
  let providerReportedCost: number | undefined;
  try {
    // `fetch` would quote an invalid header value, and so the key, in its error.
    if (!/^[\u0021-\u007E]+$/.test(apiKey)) {
      throw new AniwaffleSpeechError(
        'The Aniwaffle API key contains a character that is not allowed in a key',
        AgentRuntimeErrorType.InvalidProviderAPIKey,
      );
    }

    const { body, format, sampleRate } = buildAniwaffleSpeechRequest(payload, requestModel);
    const pricing = await getModelPricing(payload.model, provider, options.pricingContext);

    log('tts request: model=%s voice=%s format=%s', requestModel, body.voice_id, format);

    const response = await fetch(`${options.baseURL}/v1/tts`, {
      body: JSON.stringify(body),
      headers: {
        // Names the integration, like the attribution headers of the OpenRouter runtime.
        ...clientHeader(options.headers),
        ...options.headers,
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal: options.signal,
    });

    if (!response.ok) throw await toSpeechError(response, { ...options, apiKey });

    checkEncoding(response.headers, format === 'aac' ? 'aac' : 'pcm');

    const data = Buffer.from(await response.arrayBuffer());
    if (data.byteLength === 0) {
      throw new AniwaffleSpeechError(
        'Aniwaffle returned empty audio',
        AgentRuntimeErrorType.ProviderBizError,
      );
    }

    // The USD charge. A missing header means unknown; `0.000000` means no charge.
    providerReportedCost = readProviderReportedCost({
      usage: { cost: response.headers.get('x-cost-usd') },
    });

    const pcm = {
      ...readPcmLayout(response.headers, requestModel, sampleRate),
      bitsPerSample: 16,
      data,
    };
    if (format !== 'aac' && data.byteLength % (pcm.channels * 2) !== 0) {
      throw new AniwaffleSpeechError(
        'Aniwaffle returned incomplete audio',
        AgentRuntimeErrorType.ProviderBizError,
      );
    }

    const audio =
      format === 'mp3' ? await encodeMp3(pcm, MP3_KBPS) : format === 'wav' ? encodeWav(pcm) : data;

    // Encoding takes a moment on long audio; a call aborted meanwhile has no result to report.
    options.signal?.throwIfAborted();

    log('tts done: %d bytes, %d channels', audio.byteLength, pcm.channels);

    result = {
      audio: toArrayBuffer(audio),
      format,
      usage: convertTextToSpeechUsage(body.text as string, pricing),
    };
  } catch (error) {
    if (isAbort(error, options.signal)) {
      throw options.signal?.aborted ? options.signal.reason : error;
    }

    const speechError = error instanceof AniwaffleSpeechError ? error : toUnexpectedError(error);
    log('tts error: status=%s code=%s', speechError.detail?.status, speechError.detail?.code);

    throw AgentRuntimeError.chat({
      error: { message: speechError.message, ...speechError.detail },
      errorType: speechError.errorType,
      provider,
    } satisfies ChatCompletionErrorPayload);
  }

  await options.onUsage?.(result.usage!);
  if (providerReportedCost !== undefined) {
    await options.onProviderReportedCost?.(providerReportedCost);
  }

  return result;
}
