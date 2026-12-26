import type { AIASRModelCard } from '../../types';

/**
 * Dedicated Gemini speech-to-text models billed per audio input token and text output token.
 * @see https://ai.google.dev/gemini-api/docs/pricing
 */
export const googleASRModels: AIASRModelCard[] = [
  {
    description:
      'Gemini 3.5 Transcribe is Google’s dedicated speech-to-text model for accurate multilingual audio transcription.',
    displayName: 'Gemini 3.5 Transcribe',
    enabled: true,
    id: 'gemini-3.5-transcribe',
    isOfficial: true,
    pricing: {
      units: [
        { name: 'audioInput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 12, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'asr',
  },
];
