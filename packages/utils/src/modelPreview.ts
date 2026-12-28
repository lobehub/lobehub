const formats = ['glb', 'gltf', 'vrm', 'obj', 'ply', 'stl', 'fbx'] as const;
export type ModelFormat = (typeof formats)[number];

export const getModelFormat = (name?: string, mime?: string): ModelFormat | undefined => {
  const extension = name?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const format = formats.find((item) => item === extension);
  if (format) return format;
  switch (mime?.split(';')[0].trim().toLowerCase()) {
    case 'model/gltf-binary': {
      return 'glb';
    }
    case 'model/gltf+json': {
      return 'gltf';
    }
    case 'model/stl': {
      return 'stl';
    }
    case 'model/obj': {
      return 'obj';
    }
    default: {
      return undefined;
    }
  }
};

export const MAX_MODEL_BYTES = 20 * 1024 * 1024;
