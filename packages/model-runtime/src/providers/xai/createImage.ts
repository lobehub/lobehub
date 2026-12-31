import createDebug from 'debug';

import type { CreateImageOptions } from '../../core/openaiCompatible';
import type { CreateImagePayload, CreateImageResponse } from '../../types/image';
import { AgentRuntimeError } from '../../utils/createError';

const log = createDebug('lobe-image:xai');

interface XAIImageRequest {
  aspect_ratio?:
    | '1:1'
    | '3:4'
    | '4:3'
    | '9:16'
    | '16:9'
    | '2:3'
    | '3:2'
    | '9:19.5'
    | '19.5:9'
    | '9:20'
    | '20:9'
    | '1:2'
    | '2:1'
    | 'auto';
  image?: {
    type: 'image_url';
    url: string;
  };
  images?: Array<{
    type: 'image_url';
    url: string;
  }>;
  mask?: {
    type: 'image_url';
    url: string;
  };
  model: string;
  n?: number;
  prompt: string;
  /**
   * Only supported by `grok-imagine-image-2.0`; xAI defaults to `medium` when omitted.
   */
  quality?: 'low' | 'medium' | 'high';
  resolution?: '1k' | '1.5k' | '2k';
  response_format?: 'url' | 'b64_json';
  size?: string;
  style?: string;
  user?: string;
}

interface XAIImageData {
  b64_json?: string | null;
  mime_type?: string | null;
  revised_prompt?: string;
  url?: string | null;
}

interface XAIImageResponse {
  data: XAIImageData[];
}

/**
 * Create image using XAI (Grok) API
 */
export async function createXAIImage(
  payload: CreateImagePayload,
  options: CreateImageOptions,
): Promise<CreateImageResponse> {
  const { apiKey, baseURL, provider } = options;
  const { model, params } = payload;

  try {
    const hasImageUrl = params.imageUrl && params.imageUrl !== '';
    const hasImageUrls = params.imageUrls && params.imageUrls.length > 0;
    const isImageEdit = hasImageUrl || hasImageUrls;
    const endpoint = isImageEdit ? `${baseURL}/images/edits` : `${baseURL}/images/generations`;

    const requestBody: XAIImageRequest = {
      model,
      prompt: params.prompt,
    };

    if (!isImageEdit && params.aspectRatio) {
      requestBody.aspect_ratio = params.aspectRatio as XAIImageRequest['aspect_ratio'];
    }

    if (params.resolution) {
      requestBody.resolution = params.resolution as XAIImageRequest['resolution'];
    }

    if (params.quality) {
      requestBody.quality = params.quality as XAIImageRequest['quality'];
    }

    if (isImageEdit) {
      if (hasImageUrl && params.imageUrl) {
        requestBody.image = {
          type: 'image_url',
          url: params.imageUrl,
        };
      } else if (hasImageUrls && params.imageUrls) {
        requestBody.images = params.imageUrls.map((url) => ({
          type: 'image_url',
          url,
        }));
      }
    }

    log('Calling XAI image API: %s with body: %O', endpoint, requestBody);

    const response = await fetch(endpoint, {
      body: JSON.stringify(requestBody),
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });

    if (!response.ok) {
      let errorData;
      try {
        errorData = await response.json();
      } catch {
        // Failed to parse JSON error response
      }

      throw new Error(
        `XAI API error (${response.status}): ${errorData?.error?.message || response.statusText}`,
      );
    }

    const data: XAIImageResponse = await response.json();

    log('Image generation response: %O', data);

    if (!data.data || data.data.length === 0) {
      throw new Error('No images generated in response');
    }

    const imageData = data.data[0];

    if (!imageData) {
      throw new Error('No valid image data in response');
    }

    let imageUrl: string;

    if (imageData.url) {
      imageUrl = imageData.url;
      log('Image generated successfully: %s', imageUrl);
    } else if (imageData.b64_json) {
      const mimeType = imageData.mime_type?.trim() || 'image/jpeg';
      imageUrl = `data:${mimeType};base64,${imageData.b64_json}`;
      log(
        'Image generated successfully from base64 (mimeType: %s, length: %d)',
        mimeType,
        imageUrl.length,
      );
    } else {
      throw new Error('No valid image URL or base64 data in response');
    }

    return { imageUrl };
  } catch (error) {
    log('Error in createXAIImage: %O', error);

    throw AgentRuntimeError.createImage({
      error: error as any,
      errorType: 'ProviderBizError',
      provider,
    });
  }
}
