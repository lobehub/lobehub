import { describe, expect, it } from 'vitest';

import { applyVariant } from './appleModel';

describe('applyVariant', () => {
  it('puts the values of the chosen colour over those of the device', () => {
    const device = {
      '/root/Metal/Shader.inputs:diffuseColor': {
        fields: { default: [0, 0, 0], typeName: 'color3f' },
        specType: 1,
      },
    };
    applyVariant(
      device,
      {
        '/root/{color=Dark}/Metal/Shader.inputs:diffuseColor': { fields: { default: [1, 1, 1] } },
        '/root/{color=Light}/Metal/Shader': { fields: { specifier: 1 } },
        '/root/{color=Light}/Metal/Shader.inputs:diffuseColor': { fields: { default: [2, 2, 2] } },
        '/root/{color=Light}/Metal/Shader.inputs:metallic': { fields: { default: 1 }, specType: 1 },
      },
      'Light',
    );

    expect(device).toEqual({
      '/root/Metal/Shader.inputs:diffuseColor': {
        fields: { default: [2, 2, 2], typeName: 'color3f' },
        specType: 1,
      },
      '/root/Metal/Shader.inputs:metallic': { fields: { default: 1 }, specType: 1 },
    });
  });
});
