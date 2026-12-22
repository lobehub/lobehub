import type { Pricing } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { resolveImagePriceMultiplier, resolveImageSinglePrice } from './resolveImageSinglePrice';

const tokenPricing: Pricing = {
  approximatePricePerImage: 0.035,
  units: [{ name: 'imageOutput', rate: 34.8, strategy: 'fixed', unit: 'millionTokens' }],
};

const lowBaselineTokenPricing: Pricing = {
  approximatePricePerImage: 0.0065,
  units: [
    { name: 'textInput', rate: 5, strategy: 'fixed', unit: 'millionTokens' },
    { name: 'imageInput', rate: 8, strategy: 'fixed', unit: 'millionTokens' },
    { name: 'imageOutput', rate: 30, strategy: 'fixed', unit: 'millionTokens' },
  ],
};

describe('resolveImagePriceMultiplier', () => {
  it('counts static output as one image', () => {
    expect(resolveImagePriceMultiplier()).toBe(1);
    expect(resolveImagePriceMultiplier({ frameCount: 64, outputFormat: 'png' })).toBe(1);
  });

  it('scales GIF output with its frame count, never below one image', () => {
    expect(resolveImagePriceMultiplier({ frameCount: 14, outputFormat: 'gif' })).toBe(2);
    expect(resolveImagePriceMultiplier({ frameCount: 2, outputFormat: 'gif' })).toBe(1);
  });

  it('counts a GIF without a frame count as one image', () => {
    expect(resolveImagePriceMultiplier({ outputFormat: 'gif' })).toBe(1);
  });
});

describe('resolveImageSinglePrice', () => {
  it('returns the approximate price for static output', () => {
    expect(resolveImageSinglePrice(tokenPricing)).toEqual({ approximatePrice: 0.035 });
  });

  it('holds the price of every possible layer for a layer decomposition', () => {
    const { approximatePrice } = resolveImageSinglePrice(tokenPricing, { imageTask: 'layers' });

    // Background plate plus up to 6 foreground layers
    expect(approximatePrice).toBeCloseTo(0.035 * 7);
  });

  it('holds the price of the requested layer count when one is set', () => {
    const { approximatePrice } = resolveImageSinglePrice(tokenPricing, {
      imageTask: 'layers',
      layerCount: 4,
    });

    expect(approximatePrice).toBeCloseTo(0.035 * 4);
  });

  it('never holds less than one image for a malformed layer count', () => {
    expect(resolveImagePriceMultiplier({ imageTask: 'layers', layerCount: -5 })).toBe(1);
    expect(resolveImagePriceMultiplier({ imageTask: 'layers', layerCount: 0 })).toBe(1);
  });

  it('ignores a layer count on a normal generation', () => {
    expect(resolveImageSinglePrice(tokenPricing, { imageTask: 'generate', layerCount: 4 })).toEqual(
      { approximatePrice: 0.035 },
    );
  });

  it('counts a normal generation task as one image', () => {
    expect(resolveImageSinglePrice(tokenPricing, { imageTask: 'generate' })).toEqual({
      approximatePrice: 0.035,
    });
  });

  it('raises the approximate price for multi-frame GIF output', () => {
    const { approximatePrice } = resolveImageSinglePrice(tokenPricing, {
      frameCount: 70,
      outputFormat: 'gif',
    });

    expect(approximatePrice).toBeCloseTo(0.35);
  });

  it('keeps fixed per-image prices unchanged', () => {
    const pricing: Pricing = {
      units: [{ name: 'imageGeneration', rate: 0.04, strategy: 'fixed', unit: 'image' }],
    };

    expect(resolveImageSinglePrice(pricing, { frameCount: 70, outputFormat: 'gif' })).toEqual({
      price: 0.04,
    });
  });

  it('raises the approximate price when quality requires more output tokens than the low baseline', () => {
    expect(resolveImageSinglePrice(lowBaselineTokenPricing, { quality: 'low' })).toEqual({
      approximatePrice: 0.0065,
    });
    expect(resolveImageSinglePrice(lowBaselineTokenPricing, { quality: 'auto' })).toEqual({
      approximatePrice: 0.0065,
    });

    const medium = resolveImageSinglePrice(lowBaselineTokenPricing, {
      quality: 'medium',
    }).approximatePrice!;
    const high = resolveImageSinglePrice(lowBaselineTokenPricing, {
      quality: 'high',
    }).approximatePrice!;
    const xhigh = resolveImageSinglePrice(lowBaselineTokenPricing, {
      quality: 'xhigh',
    }).approximatePrice!;
    const max = resolveImageSinglePrice(lowBaselineTokenPricing, {
      quality: 'max',
    }).approximatePrice!;

    expect(medium).toBeCloseTo((1300 / 1_000_000) * 30, 6);
    expect(high).toBeCloseTo((2100 / 1_000_000) * 30, 6);
    expect(xhigh).toBeCloseTo((4500 / 1_000_000) * 30, 6);
    expect(max).toBeCloseTo((7200 / 1_000_000) * 30, 6);
  });

  it('never lowers a card approximatePricePerImage below its baseline on quality', () => {
    const higherBaselinePricing: Pricing = {
      approximatePricePerImage: 0.053,
      units: [{ name: 'imageOutput', rate: 30, strategy: 'fixed', unit: 'millionTokens' }],
    };

    expect(resolveImageSinglePrice(higherBaselinePricing, { quality: 'medium' })).toEqual({
      approximatePrice: 0.053,
    });
    expect(resolveImageSinglePrice(higherBaselinePricing, { quality: 'low' })).toEqual({
      approximatePrice: 0.053,
    });
  });

  it('adds estimated input-image token cost for each reference image', () => {
    const perRef = (1600 / 1_000_000) * 8;

    expect(
      resolveImageSinglePrice(lowBaselineTokenPricing, {
        imageUrls: ['https://example.com/a.png'],
        quality: 'low',
      }).approximatePrice,
    ).toBeCloseTo(0.0065 + perRef, 6);

    expect(
      resolveImageSinglePrice(lowBaselineTokenPricing, {
        imageUrls: [
          'https://example.com/a.png',
          'https://example.com/b.png',
          'https://example.com/c.png',
          '   ',
        ],
        quality: 'medium',
      }).approximatePrice,
    ).toBeCloseTo((1300 / 1_000_000) * 30 + 3 * perRef, 6);

    expect(
      resolveImageSinglePrice(lowBaselineTokenPricing, {
        imageUrl: 'https://example.com/single.png',
      }).approximatePrice,
    ).toBeCloseTo(0.0065 + perRef, 6);
  });

  it('falls back to textInput token rate when a token-billed model omits imageInput', () => {
    const textInputFallbackPricing: Pricing = {
      approximatePricePerImage: 0.067,
      units: [
        { name: 'imageOutput', rate: 60, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    };

    expect(
      resolveImageSinglePrice(textInputFallbackPricing, {
        imageUrls: ['https://example.com/a.png', 'https://example.com/b.png'],
      }).approximatePrice,
    ).toBeCloseTo(0.067 + 2 * ((1600 / 1_000_000) * 0.5), 6);
  });

  it('adds reference-image input cost once per generation without multiplying by layer count', () => {
    const perRef = (1600 / 1_000_000) * 8;

    expect(
      resolveImageSinglePrice(lowBaselineTokenPricing, {
        imageTask: 'layers',
        imageUrls: ['https://example.com/a.png', 'https://example.com/b.png'],
        layerCount: 4,
        quality: 'medium',
      }).approximatePrice,
    ).toBeCloseTo((1300 / 1_000_000) * 30 * 4 + 2 * perRef, 6);
  });
});
