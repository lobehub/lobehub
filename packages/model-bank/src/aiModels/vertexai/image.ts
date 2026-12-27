import { nanoBananaParameters } from '../../const/imageParameters';
import type { AIImageModelCard } from '../../types/aiModel';
import { imagenGenParameters } from '../google';

export const vertexaiImageModels: AIImageModelCard[] = [
  {
    description:
      'Nano Banana is Google’s newest, fastest, and most efficient native multimodal model, enabling conversational image generation and editing.',
    displayName: 'Nano Banana',
    enabled: true,
    id: 'gemini-2.5-flash-image:image',
    parameters: nanoBananaParameters,
    pricing: {
      approximatePricePerImage: 0.039,
      units: [
        { name: 'textInput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'imageOutput', rate: 30, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-08-26',
    type: 'image',
  },
  {
    description: 'Imagen 4th generation text-to-image model series',
    displayName: 'Imagen 4',
    enabled: true,
    id: 'imagen-4.0-generate-001',
    organization: 'Deepmind',
    parameters: imagenGenParameters,
    pricing: {
      units: [{ name: 'imageGeneration', rate: 0.04, strategy: 'fixed', unit: 'image' }],
    },
    releasedAt: '2025-08-15',
    type: 'image',
  },
  {
    description: 'Imagen 4th generation text-to-image model series Ultra version',
    displayName: 'Imagen 4 Ultra',
    enabled: true,
    id: 'imagen-4.0-ultra-generate-001',
    organization: 'Deepmind',
    parameters: imagenGenParameters,
    pricing: {
      units: [{ name: 'imageGeneration', rate: 0.06, strategy: 'fixed', unit: 'image' }],
    },
    releasedAt: '2025-08-15',
    type: 'image',
  },
  {
    description: 'Imagen 4th generation text-to-image model series Fast version',
    displayName: 'Imagen 4 Fast',
    enabled: true,
    id: 'imagen-4.0-fast-generate-001',
    organization: 'Deepmind',
    parameters: imagenGenParameters,
    pricing: {
      units: [{ name: 'imageGeneration', rate: 0.02, strategy: 'fixed', unit: 'image' }],
    },
    releasedAt: '2025-08-15',
    type: 'image',
  },
];
