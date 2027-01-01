import type { ModelFormat } from '@lobechat/utils/modelPreview';
import {
  DoubleSide,
  LoadingManager,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  Points,
  PointsMaterial,
  type Texture,
} from 'three';

export const parseModel = async (format: ModelFormat, bytes: ArrayBuffer): Promise<Object3D> => {
  // A preview is authorized for one file only. Embedded images may use blob URLs.
  const manager = new LoadingManager().setURLModifier((url) => {
    if (/^(data:|blob:)/i.test(url)) return url;
    throw new Error('External model resource');
  });
  switch (format) {
    case 'glb':
    case 'vrm':
    case 'gltf': {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      return (await new GLTFLoader(manager).parseAsync(bytes, '')).scene;
    }
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      return new OBJLoader(manager).parse(new TextDecoder().decode(bytes));
    }
    case 'fbx': {
      const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
      return new FBXLoader(manager).parse(bytes, '');
    }
    case 'stl':
    case 'ply': {
      const geometry =
        format === 'stl'
          ? new (await import('three/examples/jsm/loaders/STLLoader.js')).STLLoader(manager).parse(
              bytes,
            )
          : new (await import('three/examples/jsm/loaders/PLYLoader.js')).PLYLoader(manager).parse(
              bytes,
            );
      const vertexColors = geometry.hasAttribute('color');
      if (format === 'ply' && !geometry.index)
        return new Points(
          geometry,
          new PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors }),
        );
      if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
      return new Mesh(geometry, new MeshStandardMaterial({ side: DoubleSide, vertexColors }));
    }
  }
};

export const disposeModel = (root: Object3D) => {
  const textures = new Set<Texture>();
  root.traverse((child) => {
    const mesh = child as Mesh;
    mesh.geometry?.dispose();
    for (const material of [mesh.material].flat()) {
      if (!material) continue;
      for (const value of Object.values(material)) {
        if ((value as Texture)?.isTexture) textures.add(value as Texture);
      }
      material.dispose();
    }
  });
  for (const texture of textures) {
    texture.dispose();
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap)
      texture.image.close();
  }
};
