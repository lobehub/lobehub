import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyLookupPricingParamDefaults,
  findImageTaskViolation,
  findUnsupportedImageParams,
  findUnsupportedLookupPricingParam,
  hasExplicitImageSize,
  sanitizeDynamicImageParamValues,
  validateNoUrlsInConfig,
} from './utils';

const getModelPricingMock = vi.hoisted(() => vi.fn());
const getModelParametersMock = vi.hoisted(() => vi.fn());

vi.mock('@lobechat/model-runtime', () => ({
  getModelPricing: getModelPricingMock,
  getModelParameters: getModelParametersMock,
}));

const lookupPricing = {
  units: [
    {
      lookup: {
        prices: {
          low_1k: 0.04,
          low_2k: 0.06,
          medium_1k: 0.06,
          medium_2k: 0.08,
        },
        pricingParams: ['quality', 'resolution'],
      },
      name: 'imageGeneration',
      strategy: 'lookup',
      unit: 'image',
    },
  ],
};

const modelParameters = {
  aspectRatio: { default: 'auto', enum: ['auto', '1:1'] },
  quality: { default: 'medium', enum: ['low', 'medium'] },
  resolution: { default: '1k', enum: ['1k', '2k'] },
};

describe('applyLookupPricingParamDefaults', () => {
  beforeEach(() => {
    getModelPricingMock.mockClear();
    getModelParametersMock.mockClear();
  });

  it('fills missing lookup params from model card defaults', async () => {
    getModelPricingMock.mockResolvedValue(lookupPricing);
    getModelParametersMock.mockResolvedValue(modelParameters);

    const result = await applyLookupPricingParamDefaults(
      { prompt: 'a red apple', resolution: '2k' },
      'grok-imagine-image-2.0',
      'lobehub',
    );

    expect(result).toEqual({
      prompt: 'a red apple',
      quality: 'medium',
      resolution: '2k',
    });
  });

  it('keeps explicit client params and only fills the absent ones', async () => {
    getModelPricingMock.mockResolvedValue(lookupPricing);
    getModelParametersMock.mockResolvedValue(modelParameters);

    const result = await applyLookupPricingParamDefaults(
      { prompt: 'a red apple', quality: 'low', resolution: '1k' },
      'grok-imagine-image-2.0',
      'lobehub',
    );

    expect(result).toEqual({ prompt: 'a red apple', quality: 'low', resolution: '1k' });
  });

  it('returns params untouched when pricing has no imageGeneration lookup unit', async () => {
    getModelPricingMock.mockResolvedValue({
      units: [{ name: 'imageGeneration', rate: 0.02, strategy: 'fixed', unit: 'image' }],
    });

    const params = { prompt: 'a red apple' };
    const result = await applyLookupPricingParamDefaults(params, 'grok-imagine-image', 'lobehub');

    expect(result).toBe(params);
    expect(getModelParametersMock).not.toHaveBeenCalled();
  });

  it('returns params untouched when pricing is missing', async () => {
    getModelPricingMock.mockResolvedValue(undefined);

    const params = { prompt: 'a red apple' };
    const result = await applyLookupPricingParamDefaults(params, 'unknown-model', 'lobehub');

    expect(result).toBe(params);
  });

  it('returns params untouched when pricing lookup fails', async () => {
    getModelPricingMock.mockRejectedValue(new Error('model config unavailable'));

    const params = { prompt: 'a red apple' };
    const result = await applyLookupPricingParamDefaults(
      params,
      'grok-imagine-image-2.0',
      'lobehub',
    );

    expect(result).toBe(params);
  });

  it('returns params untouched when model card has no parameters', async () => {
    getModelPricingMock.mockResolvedValue(lookupPricing);
    getModelParametersMock.mockResolvedValue(undefined);

    const params = { prompt: 'a red apple' };
    const result = await applyLookupPricingParamDefaults(
      params,
      'grok-imagine-image-2.0',
      'lobehub',
    );

    expect(result).toBe(params);
  });

  it('skips model-card defaults that are null and leaves the param absent', async () => {
    getModelPricingMock.mockResolvedValue(lookupPricing);
    getModelParametersMock.mockResolvedValue({
      quality: { default: 'medium' },
      resolution: { default: null },
    });

    const result = await applyLookupPricingParamDefaults(
      { prompt: 'a red apple' },
      'grok-imagine-image-2.0',
      'lobehub',
    );

    expect(result).toEqual({ prompt: 'a red apple', quality: 'medium' });
  });

  it('treats null lookup params as missing and backfills defaults', async () => {
    getModelPricingMock.mockResolvedValue(lookupPricing);
    getModelParametersMock.mockResolvedValue(modelParameters);

    const result = await applyLookupPricingParamDefaults(
      { prompt: 'a red apple', quality: null, resolution: null },
      'grok-imagine-image-2.0',
      'lobehub',
    );

    expect(result).toEqual({
      prompt: 'a red apple',
      quality: 'medium',
      resolution: '1k',
    });
  });
});

describe('validateNoUrlsInConfig utility', () => {
  describe('valid configurations', () => {
    it('should pass with normal keys', () => {
      const config = {
        imageUrl: 'images/photo.jpg',
        imageUrls: ['files/doc.pdf', 'assets/video.mp4'],
        prompt: 'Generate an image',
      };

      expect(() => validateNoUrlsInConfig(config)).not.toThrow();
    });

    it('should pass with empty strings', () => {
      const config = {
        imageUrl: '',
        imageUrls: [],
        prompt: 'Generate an image',
      };

      expect(() => validateNoUrlsInConfig(config)).not.toThrow();
    });

    it('should pass with null/undefined values', () => {
      const config = {
        imageUrl: null,
        imageUrls: undefined,
        prompt: 'Generate an image',
      };

      expect(() => validateNoUrlsInConfig(config)).not.toThrow();
    });
  });

  describe('invalid configurations', () => {
    it('should throw for https URL in imageUrl', () => {
      const config = {
        imageUrl: 'https://s3.amazonaws.com/bucket/image.jpg',
        prompt: 'Generate an image',
      };

      expect(() => validateNoUrlsInConfig(config)).toThrow(
        'Invalid configuration: Found full URL instead of key at imageUrl',
      );
    });

    it('should throw for http URL in imageUrls array', () => {
      const config = {
        imageUrls: ['files/doc.pdf', 'http://example.com/image.jpg'],
        prompt: 'Generate an image',
      };

      expect(() => validateNoUrlsInConfig(config)).toThrow(
        'Invalid configuration: Found full URL instead of key at imageUrls[1]',
      );
    });

    it('should throw for nested URL in complex object', () => {
      const config = {
        settings: {
          imageConfig: {
            url: 'https://cdn.example.com/very-long-url-that-exceeds-100-characters-to-test-truncation-functionality.jpg',
          },
        },
      };

      expect(() => validateNoUrlsInConfig(config)).toThrow(
        'Invalid configuration: Found full URL instead of key at settings.imageConfig.url',
      );
      expect(() => validateNoUrlsInConfig(config)).toThrow(
        'https://cdn.example.com/very-long-url-that-exceeds-100-characters-to-test-truncation-func',
      );
    });

    it('should throw for presigned URL with query parameters', () => {
      const config = {
        imageUrl: 'https://s3.amazonaws.com/bucket/file.jpg?X-Amz-Signature=abc&X-Amz-Expires=3600',
      };

      expect(() => validateNoUrlsInConfig(config)).toThrow(
        'All URLs must be converted to storage keys before database insertion',
      );
    });
  });

  describe('edge cases', () => {
    it('should handle deeply nested structures', () => {
      const config = {
        level1: {
          level2: {
            level3: {
              level4: ['normal-key', 'https://bad-url.com'],
            },
          },
        },
      };

      expect(() => validateNoUrlsInConfig(config)).toThrow(
        'Invalid configuration: Found full URL instead of key at level1.level2.level3.level4[1]',
      );
    });

    it('should not throw for strings that contain but do not start with http', () => {
      const config = {
        imageUrl: 'some-prefix-https://example.com',
        description: 'This text contains http:// but is not a URL',
      };

      expect(() => validateNoUrlsInConfig(config)).not.toThrow();
    });
  });
});

describe('findUnsupportedImageParams', () => {
  const gptImageSchema = {
    imageUrls: { default: [] },
    prompt: { default: '' },
    quality: { default: 'auto', enum: ['auto', 'high'] },
    size: { default: 'auto', enum: ['auto', '1024x1024'] },
  };

  it('reports keys the model does not declare', () => {
    expect(
      findUnsupportedImageParams(
        { height: 2048, prompt: 'a cat', size: '1024x1024', width: 2048 },
        gptImageSchema,
      ),
    ).toEqual(['height', 'width']);
  });

  it('accepts declared keys and prompt', () => {
    expect(
      findUnsupportedImageParams(
        { prompt: 'a cat', quality: 'high', size: 'auto' },
        gptImageSchema,
      ),
    ).toEqual([]);
  });

  it('ignores keys without a value', () => {
    expect(
      findUnsupportedImageParams(
        { imageUrl: null, prompt: 'a cat', seed: undefined },
        gptImageSchema,
      ),
    ).toEqual([]);
  });
});

describe('sanitizeDynamicImageParamValues', () => {
  const geminiSchema = {
    aspectRatio: {
      default: 'auto',
      enum: ['auto', '1:1', '3:4', '4:3', '9:16', '16:9', '21:9'],
    },
    imageUrls: { default: [] },
    prompt: { default: '' },
    resolution: { default: '1K', enum: ['1K', '2K', '4K'] },
    watermark: { default: false },
  };

  it('strips unsupported resolution enum values while keeping valid ones', () => {
    expect(
      sanitizeDynamicImageParamValues(
        { aspectRatio: '9:16', prompt: 'a fox', resolution: '768P' },
        geminiSchema,
      ),
    ).toEqual({ aspectRatio: '9:16', prompt: 'a fox' });

    expect(
      sanitizeDynamicImageParamValues(
        { aspectRatio: '9:16', prompt: 'a fox', resolution: '2K' },
        geminiSchema,
      ),
    ).toEqual({ aspectRatio: '9:16', prompt: 'a fox', resolution: '2K' });
  });

  it('normalizes case-insensitive enum matches', () => {
    expect(
      sanitizeDynamicImageParamValues({ prompt: 'a fox', resolution: '2k' }, geminiSchema),
    ).toEqual({ prompt: 'a fox', resolution: '2K' });
  });

  it('snaps unsupported numeric aspectRatio values to the closest declared ratio and strips unparseable ones', () => {
    expect(
      sanitizeDynamicImageParamValues(
        { aspectRatio: '1200:630', prompt: 'og banner' },
        geminiSchema,
      ),
    ).toEqual({ aspectRatio: '16:9', prompt: 'og banner' });

    expect(
      sanitizeDynamicImageParamValues(
        { aspectRatio: '1080:1920', prompt: 'mobile poster' },
        geminiSchema,
      ),
    ).toEqual({ aspectRatio: '9:16', prompt: 'mobile poster' });

    expect(
      sanitizeDynamicImageParamValues({ aspectRatio: 'wide', prompt: 'banner' }, geminiSchema),
    ).toEqual({ prompt: 'banner' });
  });

  it('strips out-of-range numeric bounds and clears paired width/height together', () => {
    const fluxSchema = {
      height: { default: 1024, max: 2048, min: 512 },
      prompt: { default: '' },
      steps: { default: 20, max: 50, min: 1 },
      width: { default: 1024, max: 2048, min: 512 },
    };

    expect(
      sanitizeDynamicImageParamValues(
        { height: 1024, prompt: 'a mountain', steps: 80, width: 4096 },
        fluxSchema,
      ),
    ).toEqual({ prompt: 'a mountain' });

    expect(
      sanitizeDynamicImageParamValues(
        { height: 1024, prompt: 'a mountain', steps: 28, width: 1536 },
        fluxSchema,
      ),
    ).toEqual({ height: 1024, prompt: 'a mountain', steps: 28, width: 1536 });
  });

  it('strips non-boolean values for boolean fields and leaves non-strippable semantic directives untouched', () => {
    const layerSchema = {
      ...geminiSchema,
      imageTask: { default: 'generate', enum: ['generate', 'layers'] },
      layerCount: { default: null, max: 6, min: 3 },
    };

    expect(
      sanitizeDynamicImageParamValues(
        {
          imageTask: 'svg',
          layerCount: 99,
          prompt: 'layers',
          watermark: 'yes',
        },
        layerSchema,
      ),
    ).toEqual({
      imageTask: 'svg',
      layerCount: 99,
      prompt: 'layers',
    });
  });
});

describe('findImageTaskViolation', () => {
  const schema = { imageTask: { default: 'generate', enum: ['generate', 'layers'] } };

  it('accepts requests without an image task and normal generations', () => {
    expect(findImageTaskViolation({ prompt: 'a' }, 4, schema)).toBeUndefined();
    expect(
      findImageTaskViolation({ imageTask: 'generate', prompt: 'a' }, 4, schema),
    ).toBeUndefined();
  });

  it('rejects a task the model does not declare', () => {
    expect(findImageTaskViolation({ imageTask: 'svg', prompt: 'a' }, 1, schema)).toContain(
      'Unsupported imageTask: svg',
    );
  });

  it('requires a reference image to split into layers', () => {
    expect(findImageTaskViolation({ imageTask: 'layers', prompt: 'a' }, 1, schema)).toContain(
      'reference image',
    );
    expect(
      findImageTaskViolation({ imageTask: 'layers', imageUrls: [], prompt: 'a' }, 1, schema),
    ).toContain('reference image');
  });

  it('allows one layer decomposition per request', () => {
    const params = { imageTask: 'layers', imageUrls: ['files/a.png'], prompt: 'a' };

    expect(findImageTaskViolation(params, 1, schema)).toBeUndefined();
    expect(
      findImageTaskViolation(
        { ...params, imageUrls: undefined, imageUrl: 'files/a.png' },
        1,
        schema,
      ),
    ).toBeUndefined();
    expect(findImageTaskViolation(params, 2, schema)).toContain('imageNum: 1');
  });

  describe('layerCount', () => {
    const layerSchema = { ...schema, layerCount: { default: null, max: 6, min: 3 } };
    const params = { imageTask: 'layers', imageUrls: ['files/a.png'], prompt: 'a' };

    it('accepts a count inside the declared range, or null for auto', () => {
      expect(findImageTaskViolation({ ...params, layerCount: 3 }, 1, layerSchema)).toBeUndefined();
      expect(findImageTaskViolation({ ...params, layerCount: 6 }, 1, layerSchema)).toBeUndefined();
      expect(
        findImageTaskViolation({ ...params, layerCount: null }, 1, layerSchema),
      ).toBeUndefined();
    });

    it('rejects a count outside the range or not an integer', () => {
      for (const layerCount of [2, 7, 4.5, '4']) {
        expect(findImageTaskViolation({ ...params, layerCount }, 1, layerSchema)).toContain(
          'layerCount must be an integer from 3 to 6',
        );
      }
    });

    it('rejects a count for a model that declares no layerCount', () => {
      expect(findImageTaskViolation({ ...params, layerCount: 4 }, 1, schema)).toContain(
        'does not support layerCount',
      );
    });
  });
});

describe('findUnsupportedLookupPricingParam', () => {
  const singleParamPricing = {
    units: [
      {
        lookup: { prices: { '1K': 0.04, '2K': 0.075 }, pricingParams: ['resolution'] },
        name: 'imageGeneration',
        strategy: 'lookup',
        unit: 'image',
      },
    ],
  };

  beforeEach(() => {
    getModelPricingMock.mockReset();
  });

  it('reports a value missing from the price table without normalizing case', async () => {
    getModelPricingMock.mockResolvedValue(singleParamPricing);

    expect(
      await findUnsupportedLookupPricingParam(
        { prompt: 'a cat', resolution: '1k' },
        'alibaba/qwen-image-3',
        'fal',
      ),
    ).toEqual({ param: 'resolution', supported: ['1K', '2K'], value: '1k' });
    expect(
      await findUnsupportedLookupPricingParam({ resolution: '4K' }, 'alibaba/qwen-image-3', 'fal'),
    ).toMatchObject({ param: 'resolution', value: '4K' });
  });

  it('accepts priced values', async () => {
    getModelPricingMock.mockResolvedValue(singleParamPricing);

    expect(
      await findUnsupportedLookupPricingParam({ resolution: '2K' }, 'alibaba/qwen-image-3', 'fal'),
    ).toBeUndefined();
  });

  it('leaves missing params to the default backfill and cost service', async () => {
    getModelPricingMock.mockResolvedValue(singleParamPricing);

    expect(
      await findUnsupportedLookupPricingParam({ prompt: 'a cat' }, 'alibaba/qwen-image-3', 'fal'),
    ).toBeUndefined();
  });

  it('names the offending param of a multi-param lookup', async () => {
    getModelPricingMock.mockResolvedValue(lookupPricing);

    expect(
      await findUnsupportedLookupPricingParam(
        { quality: 'medium', resolution: '4k' },
        'grok-imagine-image-2.0',
        'lobehub',
      ),
    ).toEqual({ param: 'resolution', supported: ['1k', '2k'], value: '4k' });
    expect(
      await findUnsupportedLookupPricingParam(
        { quality: 'low', resolution: '2k' },
        'grok-imagine-image-2.0',
        'lobehub',
      ),
    ).toBeUndefined();
  });

  it('reports an unpriced combination of individually valid values', async () => {
    getModelPricingMock.mockResolvedValue({
      units: [
        {
          lookup: {
            prices: { low_1k: 0.04, medium_2k: 0.08 },
            pricingParams: ['quality', 'resolution'],
          },
          name: 'imageGeneration',
          strategy: 'lookup',
          unit: 'image',
        },
      ],
    });

    expect(
      await findUnsupportedLookupPricingParam({ quality: 'low', resolution: '2k' }, 'm', 'lobehub'),
    ).toEqual({
      param: 'quality + resolution',
      supported: ['low_1k', 'medium_2k'],
      value: 'low, 2k',
    });
  });

  it('ignores non-lookup pricing, missing pricing and pricing errors', async () => {
    getModelPricingMock.mockResolvedValue({
      units: [{ name: 'imageGeneration', rate: 0.04, strategy: 'fixed', unit: 'image' }],
    });
    expect(await findUnsupportedLookupPricingParam({ resolution: 'x' }, 'm', 'p')).toBeUndefined();

    getModelPricingMock.mockResolvedValue(undefined);
    expect(await findUnsupportedLookupPricingParam({ resolution: 'x' }, 'm', 'p')).toBeUndefined();

    getModelPricingMock.mockRejectedValue(new Error('boom'));
    expect(await findUnsupportedLookupPricingParam({ resolution: 'x' }, 'm', 'p')).toBeUndefined();
  });
});

describe('hasExplicitImageSize', () => {
  it('returns false when sizing is omitted, blank, or set to auto', () => {
    expect(hasExplicitImageSize({})).toBe(false);
    expect(hasExplicitImageSize({ prompt: 'a cat' })).toBe(false);
    expect(hasExplicitImageSize({ size: 'auto' })).toBe(false);
    expect(hasExplicitImageSize({ size: '  AUTO  ' })).toBe(false);
    expect(hasExplicitImageSize({ aspectRatio: 'auto' })).toBe(false);
    expect(hasExplicitImageSize({ resolution: 'auto' })).toBe(false);
    expect(hasExplicitImageSize({ size: '   ', aspectRatio: '', resolution: ' ' })).toBe(false);
  });

  it('returns false for non-positive or non-finite numeric dimensions', () => {
    expect(hasExplicitImageSize({ width: 0, height: 0 })).toBe(false);
    expect(hasExplicitImageSize({ width: -1024 })).toBe(false);
    expect(hasExplicitImageSize({ height: Number.NaN })).toBe(false);
    expect(hasExplicitImageSize({ width: Number.POSITIVE_INFINITY })).toBe(false);
  });

  it('returns true for explicit size, aspectRatio, resolution, width, or height', () => {
    expect(hasExplicitImageSize({ size: '1536x1024' })).toBe(true);
    expect(hasExplicitImageSize({ aspectRatio: '16:9' })).toBe(true);
    expect(hasExplicitImageSize({ resolution: '2K' })).toBe(true);
    expect(hasExplicitImageSize({ width: 1920 })).toBe(true);
    expect(hasExplicitImageSize({ height: 1080 })).toBe(true);
  });
});
