import { describe, expect, it } from 'vitest';

import { gptImage1Schema, gptImage2Schema } from '../../const/imageParameters';
import { ModelParamsMetaSchema } from '../../standard-parameters';
import { gptImage26Schema } from './gptImage26Parameters';
import { openaiImageModels } from './nonChat';

describe('gptImage26Schema', () => {
  it('declares GIF output within API bounds and six quality tiers, sharing GPT Image 2 sizes', () => {
    expect(() => ModelParamsMetaSchema.parse(gptImage26Schema)).not.toThrow();
    expect(gptImage26Schema).toMatchObject({
      frameCount: { default: 9, max: 16, min: 2, step: 1 },
      frameDurationMs: { default: 200, max: 2000, min: 20, step: 10 },
      imageUrls: gptImage2Schema.imageUrls,
      outputFormat: { default: 'png', enum: ['png', 'gif'] },
      quality: { default: 'auto', enum: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] },
      size: gptImage2Schema.size,
    });
  });

  it('keeps GIF output off GPT Image 2', () => {
    for (const key of ['outputFormat', 'frameCount', 'frameDurationMs'])
      expect(gptImage2Schema).not.toHaveProperty(key);
  });

  it('allows up to 16 reference images on GPT Image 1, 2, and 2.6 schemas', () => {
    expect(gptImage1Schema.imageUrls).toMatchObject({ maxCount: 16 });
    expect(gptImage2Schema.imageUrls).toMatchObject({ maxCount: 16 });
    expect(gptImage26Schema.imageUrls).toMatchObject({ maxCount: 16 });
  });
});

// These cards drive the available generation controls.
describe('GPT Image backgrounds', () => {
  it.each([
    'gpt-image-2',
    'gpt-image-2.5-flare',
    'gpt-image-2.5-sunburst',
    'gpt-image-2.6-flare',
    'gpt-image-2.6-sunburst',
  ])('offers transparency alongside multiple reference images on %s', (id) => {
    const card = openaiImageModels.find((model) => model.id === id);

    expect(card?.parameters).toMatchObject({
      background: { default: 'auto', enum: ['auto', 'opaque', 'transparent'] },
      imageUrls: { maxCount: 16, maxFileSize: 5 * 1024 * 1024 },
    });
  });
});
