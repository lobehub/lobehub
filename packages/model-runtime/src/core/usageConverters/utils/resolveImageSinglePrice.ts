import type { FixedPricingUnit, Pricing, RuntimeImageGenParams } from 'model-bank';
import { IMAGE_TASK_LAYERS, MAX_IMAGE_LAYERS } from 'model-bank/imageParameters';

export interface ImageSinglePriceResult {
  approximatePrice?: number;
  price?: number;
}

const DEFAULT_REFERENCE_MP = (1024 * 1024) / 1_000_000;
const TOKENS_PER_MILLION = 1_000_000;

/**
 * Frames whose combined output tokens roughly equal one static image at default settings.
 *
 * Measured on GPT Image 2.6 Flare (2026-11-05, default quality/size): a static image used 903
 * output tokens, a 2-frame GIF 555 and a 9-frame GIF 1,172, i.e. roughly 380 + 88 × frames, though
 * a later 4-frame GIF used 974. Scaling the static price by `frames / 7` (never below one image)
 * is only an admission estimate: it can fall up to ~10% below the real cost around 6–9 frames and
 * runs high for long GIFs (about 1.4× at 64 frames). The charge always settles to reported usage.
 */
const GIF_FRAMES_PER_IMAGE_PRICE = 7;

/**
 * Typical output tokens per explicit `quality` tier on token-billed image models (for example,
 * models exposing `low` / `medium` / `high` / `xhigh` / `max` quality levels). Used as a floor
 * above `approximatePricePerImage` so a card calibrated to a lower default tier scales up when a
 * higher quality is explicitly requested.
 */
const QUALITY_OUTPUT_TOKENS: Record<string, number> = {
  high: 2100,
  low: 200,
  max: 7200,
  medium: 1300,
  xhigh: 4500,
};

/**
 * Estimated input image tokens per reference image when estimating the per-generation cost of
 * token-billed image edits. Final billing settles to actual reported usage.
 */
const ESTIMATED_TOKENS_PER_REFERENCE_IMAGE = 1600;

/** Generation settings that affect the estimate; other params are accepted and ignored. */
export interface ImageSinglePriceParams {
  [key: string]: unknown;
  frameCount?: RuntimeImageGenParams['frameCount'];
  imageTask?: RuntimeImageGenParams['imageTask'];
  imageUrl?: string | null;
  imageUrls?: readonly (string | null | undefined)[] | null;
  layerCount?: RuntimeImageGenParams['layerCount'];
  outputFormat?: RuntimeImageGenParams['outputFormat'];
  quality?: string | null;
}

const isFixedUnit = (
  unit: Pricing['units'][number],
  name: FixedPricingUnit['name'],
): unit is FixedPricingUnit => unit.name === name && unit.strategy === 'fixed';

const countReferenceImages = (params?: ImageSinglePriceParams): number => {
  if (!params) return 0;

  let count = 0;
  if (typeof params.imageUrl === 'string' && params.imageUrl.trim()) {
    count += 1;
  }
  if (Array.isArray(params.imageUrls)) {
    for (const url of params.imageUrls) {
      if (typeof url === 'string' && url.trim()) {
        count += 1;
      }
    }
  }
  return count;
};

const resolveQualityAdjustedOutputPrice = (
  pricing: Pricing,
  baseApproximatePrice: number,
  params?: ImageSinglePriceParams,
): number => {
  const quality = params?.quality;
  if (!quality || !Object.hasOwn(QUALITY_OUTPUT_TOKENS, quality)) {
    return baseApproximatePrice;
  }

  const imageOutputUnit = pricing.units.find(
    (unit): unit is FixedPricingUnit =>
      isFixedUnit(unit, 'imageOutput') && unit.unit === 'millionTokens',
  );
  if (!imageOutputUnit) return baseApproximatePrice;

  const qualityOutputCost =
    (QUALITY_OUTPUT_TOKENS[quality] / TOKENS_PER_MILLION) * imageOutputUnit.rate;
  return Math.max(baseApproximatePrice, qualityOutputCost);
};

const resolveReferenceImagesInputCost = (
  pricing: Pricing,
  params?: ImageSinglePriceParams,
): number => {
  const referenceImageCount = countReferenceImages(params);
  if (referenceImageCount === 0) return 0;

  const imageInputUnit = pricing.units.find((unit) => isFixedUnit(unit, 'imageInput'));
  if (imageInputUnit) {
    if (imageInputUnit.unit === 'image') {
      return referenceImageCount * imageInputUnit.rate;
    }
    if (imageInputUnit.unit === 'millionTokens') {
      return (
        referenceImageCount *
        (ESTIMATED_TOKENS_PER_REFERENCE_IMAGE / TOKENS_PER_MILLION) *
        imageInputUnit.rate
      );
    }
  }

  // Some token-billed image models (e.g. Gemini 3.1 / 3 Pro image cards) omit a separate
  // `imageInput` unit and bill input image tokens at the `textInput` rate.
  const textInputUnit = pricing.units.find(
    (unit): unit is FixedPricingUnit =>
      isFixedUnit(unit, 'textInput') && unit.unit === 'millionTokens',
  );
  if (textInputUnit) {
    return (
      referenceImageCount *
      (ESTIMATED_TOKENS_PER_REFERENCE_IMAGE / TOKENS_PER_MILLION) *
      textInputUnit.rate
    );
  }

  return 0;
};

/**
 * How many static-image prices one generation is estimated to cost: a layer decomposition
 * returns the requested layer count, or up to {@link MAX_IMAGE_LAYERS} images when the model
 * picks the count, animated GIFs scale with their frame count,
 * everything else counts as one image.
 */
export const resolveImagePriceMultiplier = (params?: ImageSinglePriceParams): number => {
  if (params?.imageTask === IMAGE_TASK_LAYERS) {
    // Never below one image, so a malformed count from a caller cannot skip the budget check
    return typeof params.layerCount === 'number'
      ? Math.max(1, params.layerCount)
      : MAX_IMAGE_LAYERS;
  }
  if (params?.outputFormat !== 'gif' || typeof params.frameCount !== 'number') return 1;

  return Math.max(1, params.frameCount / GIF_FRAMES_PER_IMAGE_PRICE);
};

/**
 * Per-generation price of an image model. Pass the generation params to account for settings
 * that change the cost of a token-billed model, such as quality, reference images, layers, or
 * animated GIF frames.
 */
export const resolveImageSinglePrice = (
  pricing?: Pricing,
  params?: ImageSinglePriceParams,
): ImageSinglePriceResult => {
  if (!pricing) return {};

  // Priority 1: Use approximate price if explicitly provided
  if (typeof pricing.approximatePricePerImage === 'number') {
    const baseOutputPrice = resolveQualityAdjustedOutputPrice(
      pricing,
      pricing.approximatePricePerImage,
      params,
    );
    const outputPrice = baseOutputPrice * resolveImagePriceMultiplier(params);
    const referenceInputCost = resolveReferenceImagesInputCost(pricing, params);

    return {
      approximatePrice: outputPrice + referenceInputCost,
    };
  }

  // Priority 2: Calculate exact price from pricing units
  const imageGenerationUnit = pricing.units.find((unit) => unit.name === 'imageGeneration');
  if (!imageGenerationUnit) return {};

  if (imageGenerationUnit.strategy === 'fixed') {
    if (imageGenerationUnit.unit === 'image') {
      return { price: imageGenerationUnit.rate };
    }

    if (imageGenerationUnit.unit === 'megapixel') {
      return { price: imageGenerationUnit.rate * DEFAULT_REFERENCE_MP };
    }
  }

  // Lookup/tiered pricing typically requires explicit configuration; treat as unavailable here.
  return {};
};
