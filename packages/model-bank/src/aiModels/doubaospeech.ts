import { doubaoSpeech20Voices, doubaoSpeechTTSSchema } from '../const/ttsParameters';
import type { AITTSModelCard } from '../types/aiModel';

// Pay-as-you-go international price of Seed Speech TTS 2.0 on BytePlus: $30 USD per million
// characters (each Chinese character counts as two characters; each English letter, punctuation
// mark, space or newline counts as one). The model id is the V3 `X-Api-Resource-Id`; 1.0
// voices need another resource and are not offered.
// @see https://docs.byteplus.com/en/docs/byteplusvoice/TTS_Billing
const doubaoSpeechTTSModels: AITTSModelCard[] = [
  {
    description:
      'Doubao Speech Synthesis 2.0 (Seed-TTS 2.0): natural, expressive Mandarin and English speech with official 2.0 voices.',
    displayName: 'Doubao Speech 2.0',
    enabled: true,
    id: 'seed-tts-2.0',
    isOfficial: true,
    parameters: doubaoSpeechTTSSchema,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 30, strategy: 'fixed', unit: 'millionCharacters' }],
    },
    type: 'tts',
    voices: doubaoSpeech20Voices,
  },
];

export const allModels = [...doubaoSpeechTTSModels];

export default allModels;
