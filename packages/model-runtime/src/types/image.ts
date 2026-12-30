import type { ModelUsage } from '@lobechat/types';
import type { RuntimeImageGenParams } from 'model-bank';

import type { ModelPricingContext } from './pricing';

export type CreateImagePayload = {
  model: string;
  params: RuntimeImageGenParams;
};

export interface CreateImageMethodOptions {
  /** Metadata passed to hooks (billing, tracing, etc.) */
  metadata?: Record<string, unknown>;
  /** Request-scoped pricing context for model-bank pricing lookups. */
  pricingContext?: ModelPricingContext;
}

/**
 * Why return width and height?
 * 1. The configured width may differ from the actual generated width, which needs to be stored in the generation asset
 * 2. Image dimensions are needed to determine if thumbnail generation is required. Most providers return dimensions, potentially saving computation
 */
export type CreateImageResponse = {
  /**
   * Usually the provider's CDN URL, which often expires after some time and needs to be re-requested
   */
  imageUrl: string;

  /**
   * Image width
   */
  width?: number;

  /**
   * Image height
   */
  height?: number;

  /**
   * For models like GPT-image, Nano Banana which are LLMs with image output modality
   */
  modelUsage?: ModelUsage;

  /**
   * Full-canvas layers of a layer decomposition (`imageTask: 'layers'`), ordered bottom to
   * top: the background plate first, then transparent foreground layers. Stacking them in
   * order rebuilds the scene. `imageUrl` is the background plate in that case.
   */
  layers?: CreateImageLayer[];
};

export interface CreateImageLayer {
  imageUrl: string;
}

// New: Runtime interface for authenticated image download support
export interface AuthenticatedImageRuntime {
  /**
   * Get authentication headers for image download
   * Used when the image server requires authentication
   */
  getAuthHeaders: () => Record<string, string> | undefined;
}
