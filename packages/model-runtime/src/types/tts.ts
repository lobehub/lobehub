import type { ModelUsage } from '@lobechat/types';
import type { RuntimeTTSParams, TTSAudioFormat } from 'model-bank';

import type { ModelPricingContext } from './pricing';
import type { OnUsageCallback } from './routeAttempt';

export interface TextToSpeechPayload {
  input: string;
  model: string;
  /**
   * Standard TTS parameters; see `TTSModelParamsMetaSchema` in model-bank for what each
   * model declares. Providers map them onto their own request shape.
   */
  params?: RuntimeTTSParams;
  /**
   * @deprecated Use `params.speed`. Still read when `params.speed` is absent.
   */
  speed?: number;
  voice: string;
  /**
   * True when the caller gave no voice and `voice` is the model card default. Providers
   * may then substitute a voice the account can use; an explicit voice is never replaced.
   */
  voiceIsDefault?: boolean;
}

export interface TextToSpeechOptions {
  headers?: Record<string, any>;
  /** Metadata passed to hooks (billing, tracing, route attempts), e.g. `trigger`. */
  metadata?: Record<string, unknown>;
  /**
   * Receives the USD charge the upstream provider reported for this call (OpenRouter
   * `usage.cost`). Server-side only: it is kept out of `TextToSpeechResponse` and never replaces
   * the model-bank `usage.cost`, matching chat's `OnFinishData.providerReportedCost`.
   */
  onProviderReportedCost?: (cost: number) => void | Promise<void>;
  /**
   * Receives the synthesis usage (with `cost` when the model has pricing) after a
   * successful request.
   */
  onUsage?: OnUsageCallback;
  pricingContext?: ModelPricingContext;
  signal?: AbortSignal;
  /**
   * userId for the request
   */
  user?: string;
}

export interface TextToSpeechResponse {
  audio: ArrayBuffer;
  format: TTSAudioFormat;
  /** Same value reported through `options.onUsage`; undefined when unknown. */
  usage?: ModelUsage;
}

export interface CloneVoicePayload {
  /** Reference audio bytes (e.g. mp3, wav, m4a, ogg). */
  audio: ArrayBuffer | Uint8Array;
  /** Optional description or notes about the cloned voice. */
  description?: string;
  /** Original file name; its extension helps upstream format detection. */
  fileName?: string;
  /** MIME type of `audio`, e.g. `audio/mpeg`, `audio/wav`, `audio/mp4`. */
  mimeType?: string;
  /** Optional target TTS model used for routing or preview generation. */
  model?: string;
  /** Human-readable name for the cloned voice. */
  name: string;
  /** Request upstream loudness normalization when supported (e.g. MiniMax `need_volume_normalization`). */
  normalizeVolume?: boolean;
  /** Request upstream noise reduction when supported (e.g. MiniMax `need_noise_reduction`, ElevenLabs `remove_background_noise`). */
  removeBackgroundNoise?: boolean;
  /** Optional transcript or preview text for providers that support it. */
  text?: string;
  /** Optional caller-chosen voice id for providers that accept one (e.g. MiniMax). */
  voiceId?: string;
}

export interface CloneVoiceOptions {
  headers?: Record<string, any>;
  /** Metadata passed to router/hooks, e.g. `trigger`. */
  metadata?: Record<string, unknown>;
  /**
   * Receives the USD charge the upstream provider reported for this call, when available.
   * Server-side only; matches `TextToSpeechOptions.onProviderReportedCost`.
   */
  onProviderReportedCost?: (cost: number) => void | Promise<void>;
  /**
   * Receives the clone usage (e.g. preview synthesis characters) after a successful request.
   */
  onUsage?: OnUsageCallback;
  pricingContext?: ModelPricingContext;
  signal?: AbortSignal;
  /** userId for the request */
  user?: string;
}

export interface CloneVoiceResponse {
  /** Optional preview audio URL returned by providers that generate a demo clip. */
  demoAudio?: string;
  /** Recommended TTS model id for this cloned voice, when known. */
  model?: string;
  /** Human-readable name of the cloned voice. */
  name: string;
  /** Same value reported through `options.onUsage`; undefined when unknown. */
  usage?: ModelUsage;
  /** Provider voice id usable directly in `textToSpeech({ voice })`. */
  voiceId: string;
}

const MIME_TO_AUDIO_EXT: Record<string, string> = {
  'audio/flac': 'flac',
  'audio/m4a': 'm4a',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
  'audio/x-m4a': 'm4a',
  'audio/x-wav': 'wav',
};

const EXT_TO_AUDIO_MIME: Record<string, string> = {
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  mp4: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  webm: 'audio/webm',
};

/**
 * Normalize an `ArrayBuffer | Uint8Array` audio clip and its filename/MIME type into a
 * `Blob` and clean filename suitable for `FormData` uploads.
 */
export const toCloneVoiceAudioBlob = (
  audio: ArrayBuffer | Uint8Array,
  fileName?: string,
  mimeType?: string,
): { blob: Blob; fileName: string; mimeType: string } => {
  const bytes = audio instanceof Uint8Array ? audio : new Uint8Array(audio);
  // Copy into a plain ArrayBuffer-backed Uint8Array so `new Blob([copy])` satisfies strict
  // `BlobPart` typing (excludes `SharedArrayBuffer`) without casting.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);

  const normalizedMime = mimeType?.split(';')[0]?.trim().toLowerCase();
  const cleanName = fileName?.trim().replaceAll(/[/\\]/g, '_');
  const existingExt = cleanName?.includes('.')
    ? cleanName.split('.').pop()?.toLowerCase()
    : undefined;

  const resolvedMime =
    (normalizedMime && MIME_TO_AUDIO_EXT[normalizedMime] ? normalizedMime : undefined) ||
    (existingExt && EXT_TO_AUDIO_MIME[existingExt]) ||
    normalizedMime ||
    'audio/mpeg';

  const ext =
    (existingExt && EXT_TO_AUDIO_MIME[existingExt] ? existingExt : undefined) ||
    MIME_TO_AUDIO_EXT[resolvedMime] ||
    'mp3';

  const resolvedFileName = cleanName
    ? existingExt && EXT_TO_AUDIO_MIME[existingExt]
      ? cleanName
      : `${cleanName}.${ext}`
    : `voice-sample.${ext}`;

  return {
    blob: new Blob([copy], { type: resolvedMime }),
    fileName: resolvedFileName,
    mimeType: resolvedMime,
  };
};

/**
 * Merge the legacy top-level `speed` into the standard params; `params.speed` wins.
 */
export const resolveTextToSpeechParams = (payload: TextToSpeechPayload): RuntimeTTSParams => {
  const params = { ...payload.params };
  if (params.speed === undefined && payload.speed !== undefined) params.speed = payload.speed;

  return params;
};
