import { describe, expect, it } from 'vitest';

import { googleVideoModels } from '../aiModels/google/video';
import {
  extractVideoDefaultValues,
  MAX_VIDEO_SEED,
  PRESET_VIDEO_ASPECT_RATIOS,
  PRESET_VIDEO_RESOLUTIONS,
  type RuntimeVideoGenParams,
  supportsConversationalVideoEdit,
  validateVideoModelParamsSchema,
  VideoModelParamsMetaSchema,
  type VideoModelParamsSchema,
} from './video';

describe('video standard-parameters', () => {
  it.each([
    {
      id: 'gemini-omni-1.1-flash',
      defaultDuration: 8,
      maxDuration: 10,
      maxImages: 7,
      outputRate: expect.any(Number),
    },
    {
      id: 'gemini-omni-1.2-flash',
      defaultDuration: 10,
      maxDuration: 15,
      maxImages: 6,
      outputRate: 12,
    },
  ])(
    'exposes the $id defaults, limits, edit support and video rate',
    ({ id, defaultDuration, maxDuration, maxImages, outputRate }) => {
      const model = googleVideoModels.find((entry) => entry.id === id);
      if (!model?.parameters) throw new Error(`Missing video model parameters for ${id}`);
      expect(model).toMatchObject({ enabled: true, isOfficial: true });
      expect(extractVideoDefaultValues(model.parameters)).toMatchObject({
        aspectRatio: '16:9',
        duration: defaultDuration,
        resolution: '720p',
      });
      expect(model.parameters).toMatchObject({
        ...(id === 'gemini-omni-1.2-flash'
          ? {
              duration: { min: 3, max: maxDuration, maxWithEndImage: 10 },
              endImageUrl: { requiresImageUrl: true },
              imageUrl: { default: null },
            }
          : { duration: { min: 3, max: maxDuration } }),
        imageUrls: { maxCount: maxImages },
        resolution: { enum: ['360p', '720p', '1080p', '4k'] },
      });
      expect(supportsConversationalVideoEdit(id)).toBe(true);
      const rates = {
        imageInput: 1.5,
        textInput: 1.5,
        textOutput: 9,
        videoGeneration: outputRate,
        videoInput: 1.5,
      };
      const tokenUnits = Object.entries(rates).map(([name, rate]) => ({
        name,
        rate,
        strategy: 'fixed',
        unit: 'millionTokens',
      }));
      expect(model.pricing?.units).toEqual(expect.arrayContaining(tokenUnits));
    },
  );

  describe('VideoModelParamsMetaSchema', () => {
    it('should validate a complete schema', () => {
      const fullSchema: VideoModelParamsSchema = {
        aspectRatio: { default: '16:9', enum: ['16:9', '9:16', '1:1'] },
        cameraFixed: { default: false },
        duration: { default: 5, max: 10, min: 1, step: 1 },
        endImageUrl: { default: null },
        generateAudio: { default: true },
        promptExtend: { default: 'standard', enum: ['standard', 'fast'] },
        watermark: { default: false },
        webSearch: { default: true },
        imageUrl: { default: null },
        prompt: { default: '' },
        resolution: { default: '720p', enum: ['480p', '720p', '1080p'] },
        seed: { default: null },
        task: {
          default: 'text_to_video',
          enum: ['text_to_video', 'image_to_video', 'reference_to_video', 'edit'],
        },
      };

      expect(() => VideoModelParamsMetaSchema.parse(fullSchema)).not.toThrow();
    });

    it('should validate minimal schema with only prompt', () => {
      const minimalSchema: VideoModelParamsSchema = {
        prompt: { default: '' },
      };

      expect(() => VideoModelParamsMetaSchema.parse(minimalSchema)).not.toThrow();
    });

    it('should apply default values correctly', () => {
      const schema: VideoModelParamsSchema = {
        cameraFixed: {},
        generateAudio: {},
        promptExtend: { default: true },
        watermark: {},
        webSearch: {},
        prompt: {},
        seed: {},
      };

      const result = VideoModelParamsMetaSchema.parse(schema);

      expect(result.prompt.default).toBe('');
      expect(result.cameraFixed?.default).toBe(false);
      expect(result.generateAudio?.default).toBe(true);
      expect(result.promptExtend?.default).toBe(true);
      expect(result.watermark?.default).toBe(false);
      expect(result.webSearch?.default).toBe(true);
      expect(result.seed?.default).toBeNull();
      expect(result.seed?.max).toBe(MAX_VIDEO_SEED);
      expect(result.seed?.min).toBe(-1);
      expect(result.task).toBeUndefined();
    });

    it('should reject invalid types', () => {
      const invalidSchema = {
        prompt: { default: 123 }, // Should be string
      };

      expect(() => VideoModelParamsMetaSchema.parse(invalidSchema)).toThrow();
    });
  });

  describe('validateVideoModelParamsSchema', () => {
    it('should validate correct schema', () => {
      const schema: VideoModelParamsSchema = {
        prompt: { default: 'test' },
      };

      expect(() => validateVideoModelParamsSchema(schema)).not.toThrow();
    });

    it('should throw for invalid schema', () => {
      const invalidSchema = {
        prompt: { default: 42 },
      };

      expect(() => validateVideoModelParamsSchema(invalidSchema)).toThrow();
    });
  });

  describe('extractVideoDefaultValues', () => {
    it('should extract all default values from complete schema', () => {
      const schema: VideoModelParamsSchema = {
        aspectRatio: { default: '16:9', enum: ['16:9', '9:16'] },
        cameraFixed: { default: true },
        duration: { default: 5, max: 10, min: 1 },
        generateAudio: { default: false },
        promptExtend: { default: 'fast', enum: ['standard', 'fast'] },
        watermark: { default: true },
        webSearch: { default: false },
        prompt: { default: 'test prompt' },
        resolution: { default: '1080p', enum: ['720p', '1080p'] },
        seed: { default: 42 },
        task: {
          default: 'edit',
          enum: ['text_to_video', 'image_to_video', 'reference_to_video', 'edit'],
        },
      };

      const result = extractVideoDefaultValues(schema);

      expect(result.prompt).toBe('test prompt');
      expect(result.aspectRatio).toBe('16:9');
      expect(result.cameraFixed).toBe(true);
      expect(result.duration).toBe(5);
      expect(result.generateAudio).toBe(false);
      expect(result.promptExtend).toBe('fast');
      expect(result.watermark).toBe(true);
      expect(result.webSearch).toBe(false);
      expect(result.resolution).toBe('1080p');
      expect(result.seed).toBe(42);
      expect(result.task).toBe('edit');
    });

    it('should extract defaults from minimal schema', () => {
      const schema: VideoModelParamsSchema = {
        prompt: {},
      };

      const result = extractVideoDefaultValues(schema);

      expect(result.prompt).toBe('');
    });

    it('should extract null defaults for imageUrl and endImageUrl', () => {
      const schema: VideoModelParamsSchema = {
        endImageUrl: { default: null },
        imageUrl: { default: null },
        prompt: { default: 'test' },
      };

      const result = extractVideoDefaultValues(schema);

      expect(result.imageUrl).toBeNull();
      expect(result.endImageUrl).toBeNull();
    });

    it('should preserve correct types for each field', () => {
      const schema: VideoModelParamsSchema = {
        cameraFixed: { default: false },
        generateAudio: { default: true },
        promptExtend: { default: 'standard', enum: ['standard', 'fast'] },
        watermark: { default: false },
        webSearch: { default: true },
        prompt: { default: 'hello' },
        seed: { default: null },
      };

      const result = extractVideoDefaultValues(schema);

      expect(typeof result.prompt).toBe('string');
      expect(typeof result.cameraFixed).toBe('boolean');
      expect(typeof result.generateAudio).toBe('boolean');
      expect(typeof result.promptExtend).toBe('string');
      expect(typeof result.watermark).toBe('boolean');
      expect(typeof result.webSearch).toBe('boolean');
      expect(result.seed).toBeNull();
    });
  });

  describe('constants', () => {
    it('MAX_VIDEO_SEED should equal 2^32 - 1', () => {
      expect(MAX_VIDEO_SEED).toBe(4294967295);
    });

    it('PRESET_VIDEO_ASPECT_RATIOS should contain standard ratios', () => {
      expect(PRESET_VIDEO_ASPECT_RATIOS).toContain('16:9');
      expect(PRESET_VIDEO_ASPECT_RATIOS).toContain('9:16');
      expect(PRESET_VIDEO_ASPECT_RATIOS).toContain('1:1');
    });

    it('PRESET_VIDEO_RESOLUTIONS should contain standard resolutions', () => {
      expect(PRESET_VIDEO_RESOLUTIONS).toContain('480p');
      expect(PRESET_VIDEO_RESOLUTIONS).toContain('720p');
      expect(PRESET_VIDEO_RESOLUTIONS).toContain('1080p');
    });
  });

  describe('type inference', () => {
    it('RuntimeVideoGenParams should require prompt and make others optional', () => {
      const params: RuntimeVideoGenParams = {
        prompt: 'required prompt',
      };

      expect(params.prompt).toBe('required prompt');
      expect(params.cameraFixed).toBeUndefined();
      expect(params.generateAudio).toBeUndefined();
      expect(params.promptExtend).toBeUndefined();
      expect(params.watermark).toBeUndefined();
      expect(params.webSearch).toBeUndefined();
      expect(params.seed).toBeUndefined();
    });
  });
});
