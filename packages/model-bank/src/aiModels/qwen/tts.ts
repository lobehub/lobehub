import { qwen3TTSSchema } from '../../const/ttsParameters';
import type { AITTSModelCard } from '../../types/aiModel';

export const qwenTTSModels: AITTSModelCard[] = [
  {
    description:
      'Qwen3-TTS 1.7B is a multilingual zero-shot voice cloning and speech synthesis model supporting Chinese, English, Japanese, Korean, and European languages with natural cross-lingual timbre transfer.',
    displayName: 'Qwen3-TTS 1.7B',
    enabled: true,
    id: 'qwen3-tts-1.7b',
    isOfficial: true,
    organization: 'Qwen',
    parameters: qwen3TTSSchema,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 25, strategy: 'fixed', unit: 'millionCharacters' }],
    },
    type: 'tts',
  },
];
