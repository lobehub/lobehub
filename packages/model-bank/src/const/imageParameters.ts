import type { ModelParamsSchema } from '../standard-parameters';

const NANO_BANANA_ASPECT_RATIOS = [
  'auto',
  '1:1', // 1024x1024 / 2048x2048 / 4096x4096
  '2:3', // 848x1264 / 1696x2528 / 3392x5056
  '3:2', // 1264x848 / 2528x1696 / 5056x3392
  '3:4', // 896x1200 / 1792x2400 / 3584x4800
  '4:3', // 1200x896 / 2400x1792 / 4800x3584
  '4:5', // 928x1152 / 1856x2304 / 3712x4608
  '5:4', // 1152x928 / 2304x1856 / 4608x3712
  '9:16', // 768x1376 / 1536x2752 / 3072x5504
  '16:9', // 1376x768 / 2752x1536 / 5504x3072
  '21:9', // 1584x672 / 3168x1344 / 6336x2688
];

const NANO_BANANA_2_ASPECT_RATIOS = [...NANO_BANANA_ASPECT_RATIOS, '1:4', '4:1', '1:8', '8:1'];

// OpenAI /v1/images/edits accepts up to 16 input images for gpt-image-* models.
// https://platform.openai.com/docs/api-reference/images/createEdit
const GPT_IMAGE_MAX_REFERENCE_IMAGES = 16;

export const gptImage1Schema: ModelParamsSchema = {
  imageUrls: {
    default: [],
    maxCount: GPT_IMAGE_MAX_REFERENCE_IMAGES,
    maxFileSize: 5 * 1024 * 1024,
  },
  prompt: { default: '' },
  size: {
    default: 'auto',
    enum: ['auto', '1024x1024', '1536x1024', '1024x1536'],
  },
};

export const gptImage2Schema: ModelParamsSchema = {
  imageUrls: {
    default: [],
    maxCount: GPT_IMAGE_MAX_REFERENCE_IMAGES,
    maxFileSize: 5 * 1024 * 1024,
  },
  prompt: { default: '' },
  quality: {
    default: 'auto',
    enum: ['auto', 'low', 'medium', 'high'],
  },
  size: {
    default: 'auto',
    enum: [
      'auto',
      '1024x1024',
      '1536x1024',
      '1024x1536',
      '2048x2048',
      '2048x1152',
      '3840x2160',
      '2160x3840',
    ],
  },
};

// Listed field by field rather than spread from gptImage2Schema: a parameter added to
// GPT Image 2 later must not appear on 2.5 until it has been verified there.
export const gptImage25Schema: ModelParamsSchema = {
  // Flare and Sunburst both support transparency. Reuse the shared option once
  // background has been wired through the parameter validator and provider.
  ...('background' in gptImage2Schema && { background: gptImage2Schema.background }),
  imageUrls: gptImage2Schema.imageUrls,
  prompt: { default: '' },
  // The GPT Image 2.5 model pages list six quality tiers. The two extra ones are rejected
  // by gpt-image-2, which answers 400 "does not support quality 'xhigh'" (same for 'max').
  quality: {
    default: 'auto',
    enum: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
  },
  size: gptImage2Schema.size,
};

export const nanoBananaParameters: ModelParamsSchema = {
  aspectRatio: {
    default: 'auto',
    enum: NANO_BANANA_ASPECT_RATIOS,
  },
  imageUrls: {
    default: [],
  },
  prompt: { default: '' },
};

export const nanoBananaProParameters: ModelParamsSchema = {
  aspectRatio: {
    default: 'auto',
    enum: NANO_BANANA_ASPECT_RATIOS,
  },
  imageUrls: {
    default: [],
  },
  prompt: { default: '' },
  resolution: {
    default: '1K',
    enum: ['1K', '2K', '4K'],
  },
};

// Nano Banana 2 Lite has no resolution control (fixed 1K output)
export const nanoBanana2LiteParameters: ModelParamsSchema = {
  aspectRatio: {
    default: 'auto',
    enum: NANO_BANANA_2_ASPECT_RATIOS,
  },
  imageUrls: {
    default: [],
  },
  prompt: { default: '' },
  thinkingLevel: {
    default: 'minimal',
    enum: ['minimal', 'high'],
  },
};

export const nanoBanana2Parameters: ModelParamsSchema = {
  aspectRatio: {
    default: 'auto',
    enum: NANO_BANANA_2_ASPECT_RATIOS,
  },
  imageUrls: {
    default: [],
  },
  prompt: { default: '' },
  resolution: {
    default: '1K',
    // Gemini image generation API accepts `"512" | "1K" | "2K" | "4K"`.
    // See https://ai.google.dev/gemini-api/docs/image-generation
    enum: ['512', '1K', '2K', '4K'],
  },
  thinkingLevel: {
    default: 'minimal',
    enum: ['minimal', 'high'],
  },
};

export const nanoBanana21Parameters: ModelParamsSchema = {
  ...nanoBanana2Parameters,
  resolution: { default: '1K', enum: ['1K', '2K', '4K'] },
  // https://ai.google.dev/gemini-api/docs/image-generation#thinking-levels
  thinkingLevel: { default: 'medium', enum: ['minimal', 'medium', 'high'] },
};

/** Image task that splits the reference image into stacked layers. */
export const IMAGE_TASK_LAYERS = 'layers';

/**
 * Upper bound of images one layer decomposition returns: the background plate plus up
 * to 6 foreground layers. Used to size the up-front budget hold.
 * @see https://docs.cloud.google.com/gemini/platform/models/capabilities/transparent-images
 */
export const MAX_IMAGE_LAYERS = 7;

/**
 * Nano Banana 3 adds 8K output and layer decomposition on top of Nano Banana 2.1.
 * @see https://aistudio.google.com/docs/models/gemini-nano-banana-3
 */
export const nanoBanana3Parameters: ModelParamsSchema = {
  ...nanoBanana21Parameters,
  imageTask: { default: 'generate', enum: ['generate', IMAGE_TASK_LAYERS] },
  // Google, fal and WaveSpeed all count 3 to 6 layers with the background included
  layerCount: { default: null, max: 6, min: 3 },
  resolution: { default: '1K', enum: ['1K', '2K', '4K', '8K'] },
};
