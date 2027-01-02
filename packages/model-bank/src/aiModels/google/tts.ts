import { googleTTSSchema, googleTTSVoices } from '../../const/ttsParameters';
import type { AITTSModelCard } from '../../types';

/**
 * Gemini TTS through `generateContent`. Billed per token: text input and audio output
 * (about 25 audio tokens per second of speech). Standard list rates take effect on
 * 2027-01-01 after Google's 50% introductory discount ends on 2026-12-31.
 * Gemini 2.5 preview TTS is listed as legacy: Google shuts it down on 2026-11-17 at the
 * earliest and recommends the 3.8 models instead.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-tts
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-lite-tts
 * @see https://ai.google.dev/gemini-api/docs/pricing
 * @see https://ai.google.dev/gemini-api/docs/deprecations
 */
export const googleTTSModels: AITTSModelCard[] = [
  {
    contextWindowTokens: 8192,
    description:
      'Gemini 3.8 Flash TTS turns text into natural, controllable speech with 30 prebuilt voices; style, pace and tone follow natural-language instructions.',
    displayName: 'Gemini 3.8 Flash TTS',
    enabled: true,
    id: 'gemini-3.8-flash-tts',
    isOfficial: true,
    maxOutput: 16_384,
    parameters: googleTTSSchema,
    pricing: {
      units: [
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'audioOutput', rate: 18, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'tts',
    voices: googleTTSVoices,
  },
  {
    contextWindowTokens: 8192,
    description:
      'Gemini 3.8 Flash-Lite TTS is the low-cost, low-latency Gemini speech model with the same 30 prebuilt voices and instruction-driven style control.',
    displayName: 'Gemini 3.8 Flash-Lite TTS',
    enabled: true,
    id: 'gemini-3.8-flash-lite-tts',
    isOfficial: true,
    maxOutput: 16_384,
    parameters: googleTTSSchema,
    pricing: {
      units: [
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'audioOutput', rate: 12, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'tts',
    voices: googleTTSVoices,
  },
  {
    description:
      'Gemini 2.5 Flash Preview TTS is the earlier low-latency Gemini speech model. Google shuts it down on 2026-11-17; use Gemini 3.8 Flash TTS instead.',
    displayName: 'Gemini 2.5 Flash Preview TTS',
    id: 'gemini-2.5-flash-preview-tts',
    isOfficial: true,
    legacy: true,
    parameters: googleTTSSchema,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'audioOutput', rate: 10, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'tts',
    voices: googleTTSVoices,
  },
  {
    description:
      'Gemini 2.5 Pro Preview TTS is the earlier high-quality Gemini speech model. Google shuts it down on 2026-11-17; use Gemini 3.8 Flash TTS instead.',
    displayName: 'Gemini 2.5 Pro Preview TTS',
    id: 'gemini-2.5-pro-preview-tts',
    isOfficial: true,
    legacy: true,
    parameters: googleTTSSchema,
    pricing: {
      units: [
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'audioOutput', rate: 20, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'tts',
    voices: googleTTSVoices,
  },
];
