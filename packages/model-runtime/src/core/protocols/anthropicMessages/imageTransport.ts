import { isLocalOrPrivateUrl } from '@lobechat/utils/url';

import type { AnthropicCompatibleFactoryOptions } from '../../anthropicCompatible';
import { isImageUrlRejection } from '../../contextBuilders/inlineRejectedImages';

/** How an image reaches the upstream: as a URL it downloads itself, or inline. */
export type AnthropicImageTransport = 'base64' | 'url';

/**
 * Most image URLs in one request. Anthropic takes 100 images for models with a 200k context
 * window and more for larger ones; the lower number is safe for both.
 */
export const MAX_URL_IMAGES = 100;

/** The upstream fetches over the public internet, and Anthropic takes HTTPS only. */
export const isSendableImageUrl = (url: string) =>
  /^https:\/\//i.test(url) && !isLocalOrPrivateUrl(url);

/**
 * URLs only when the provider is known to accept them and neither the deployment
 * (`LLM_VISION_IMAGE_USE_BASE64`) nor the provider or channel option asks for base64.
 */
export const resolveImageTransport = (
  factory: Pick<AnthropicCompatibleFactoryOptions, 'chatCompletion'>,
  options: Record<string, any>,
): AnthropicImageTransport => {
  if (!factory.chatCompletion?.acceptsImageUrls) return 'base64';
  // `process` does not exist when the runtime runs in the browser.
  if (typeof process !== 'undefined' && process.env?.LLM_VISION_IMAGE_USE_BASE64 === '1')
    return 'base64';

  return options.sendImagesAsBase64 === true ? 'base64' : 'url';
};

/**
 * Relays word this differently, and Anthropic also refuses a URL whose image is too large, so
 * any rejected request that mentions its images counts.
 */
export const isAnthropicImageUrlRejection = (error: unknown) => {
  if (isImageUrlRejection(error)) return true;
  const { message, status } = (error ?? {}) as { message?: string; status?: number };
  if (status === 413) return true;
  return status === 400 && !!message && /image|media|\burls?\b/i.test(message);
};
