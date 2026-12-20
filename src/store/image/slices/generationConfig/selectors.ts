import { type RuntimeImageGenParamsKeys } from 'model-bank';
import { IMAGE_TASK_LAYERS } from 'model-bank/imageParameters';

import { isAutomaticGifSize } from '@/utils/normalizeImageGenerationParams';

import { type GenerationConfigState } from './initialState';

export const model = (s: GenerationConfigState) => s.model;
export const provider = (s: GenerationConfigState) => s.provider;
export const imageNum = (s: GenerationConfigState) => s.imageNum;
const uploadingImagePreviews = (s: GenerationConfigState) => s.uploadingImagePreviews;

const parameters = (s: GenerationConfigState) => s.parameters;
const parametersSchema = (s: GenerationConfigState) => s.parametersSchema;
const isSupportedParam = (paramName: RuntimeImageGenParamsKeys) => {
  return (s: GenerationConfigState) => {
    const _parametersSchema = parametersSchema(s);
    return Boolean(paramName in _parametersSchema);
  };
};

/**
 * Whether the current model will produce an animated GIF. GIF output is generation-only (the
 * OpenAI edit endpoint rejects it), so it excludes reference images.
 */
const isAnimatedOutput = (s: GenerationConfigState) =>
  isSupportedParam('outputFormat')(s) && s.parameters?.outputFormat === 'gif';

/**
 * Whether the request splits the reference image into layers instead of generating. A layer
 * decomposition needs a reference image and runs once per batch (it returns up to 7 layers).
 */
const isLayerTask = (s: GenerationConfigState) =>
  isSupportedParam('imageTask')(s) && s.parameters?.imageTask === IMAGE_TASK_LAYERS;

const isAutomaticSize = (s: GenerationConfigState) =>
  isAnimatedOutput(s) && isAutomaticGifSize(s.model, s.parameters.outputFormat);

export const imageGenerationConfigSelectors = {
  model,
  provider,
  imageNum,
  isAnimatedOutput,
  isAutomaticSize,
  isLayerTask,
  isSupportedParam,
  parameters,
  parametersSchema,
  uploadingImagePreviews,
};
