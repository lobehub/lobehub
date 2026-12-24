import {
  aniwaffleStereoTTSSchema,
  aniwaffleTTSSchema,
  aniwaffleTTSVoices,
} from '../const/ttsParameters';
import type { AITTSModelCard } from '../types/aiModel';

// Aniwaffle bills by the duration of the audio, which a per-character or per-token card
// price cannot express, so the cards carry no pricing. Usage records the characters sent, and
// the runtime reports the USD charge Aniwaffle returns with each response.
// @see https://aniwaffle.com/docs/api-reference#billing
// @see https://aniwaffle.com/docs/models
const aniwaffleTTSModels: AITTSModelCard[] = [
  {
    description:
      'Waffle Mono: expressive anime-style speech in English and Japanese with inline emotion, delivery and sound tags.',
    displayName: 'Waffle Mono 0.1 Preview',
    enabled: true,
    id: 'waffle:0.1-preview',
    parameters: aniwaffleTTSSchema,
    type: 'tts',
    voices: aniwaffleTTSVoices,
  },
  {
    description:
      'Waffle Mono Flash: the fastest Waffle model to start speaking and the most affordable, with more restrained emotion. Same voices and tags as Waffle Mono.',
    displayName: 'Waffle Mono 0.1 Flash Preview',
    enabled: true,
    id: 'waffle:0.1-flash-preview',
    parameters: aniwaffleTTSSchema,
    type: 'tts',
    voices: aniwaffleTTSVoices,
  },
  {
    description:
      'Waffle Stereo: native two-channel speech that position tags such as <left:near> place in the stereo field.',
    displayName: 'Waffle Stereo 0.1 Preview',
    enabled: true,
    id: 'waffle:0.1-stereo-preview',
    parameters: aniwaffleStereoTTSSchema,
    type: 'tts',
    voices: aniwaffleTTSVoices,
  },
];

export const allModels = [...aniwaffleTTSModels];

export default allModels;
