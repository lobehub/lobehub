import { describe, expect, it } from 'vitest';

import { ImageGenerationManifest } from './manifest';
import { ImageGenerationApiName } from './types';

describe('ImageGenerationManifest', () => {
  it('guides direct generateImage calls without provider/model lookup for ordinary framing', () => {
    expect(ImageGenerationManifest.systemRole).toContain(
      'omit provider, model, and parameters so the runtime selects an available model',
    );
    expect(ImageGenerationManifest.systemRole).toContain(
      'Do not call listImageModels or getImageModelParameters solely for ordinary framing',
    );

    const listApi = ImageGenerationManifest.api.find(
      (api) => api.name === ImageGenerationApiName.listImageModels,
    );
    const paramsApi = ImageGenerationManifest.api.find(
      (api) => api.name === ImageGenerationApiName.getImageModelParameters,
    );
    const generateApi = ImageGenerationManifest.api.find(
      (api) => api.name === ImageGenerationApiName.generateImage,
    );

    expect(listApi?.description).toContain('Do not call this for ordinary requests');
    expect(paramsApi?.description).toContain('only after choosing a specific provider and model');
    expect(generateApi?.parameters.properties.parameters.description).toContain(
      'Omit parameters (and provider/model) for general requests',
    );
  });
});
