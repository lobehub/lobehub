import { getModelFormat } from '@lobechat/utils/modelPreview';
import { Box3 } from 'three';
import { expect, it } from 'vitest';

import { disposeModel, parseModel } from './parse';

const bytes = (text: string) => new TextEncoder().encode(text).buffer;

it('recognizes model files without claiming Blender projects or archives', () => {
  expect(getModelFormat('item.GLB', 'application/octet-stream')).toBe('glb');
  expect(getModelFormat('item', 'model/gltf+json; charset=utf-8')).toBe('gltf');
  expect(getModelFormat('item.blend')).toBeUndefined();
  expect(getModelFormat('item.glb.zip')).toBeUndefined();
});

it('loads OBJ geometry', async () => {
  const model = await parseModel('obj', bytes('v 0 0 0\nv 2 0 0\nv 0 3 0\nf 1 2 3'));
  expect(new Box3().setFromObject(model).max.toArray()).toEqual([2, 3, 0]);
  disposeModel(model);
});

const triangle = {
  asset: { version: '2.0' },
  buffers: [{ byteLength: 36, uri: 'https://example.org/model.bin' }],
  bufferViews: [{ buffer: 0, byteLength: 36 }],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: 3,
      type: 'VEC3',
      min: [0, 0, 0],
      max: [1, 1, 0],
    },
  ],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  nodes: [{ mesh: 0 }],
  scenes: [{ nodes: [0] }],
};
it('loads a binary glTF triangle', async () => {
  const json = JSON.stringify({ ...triangle, buffers: [{ byteLength: 36 }] });
  const chunk = bytes(json.padEnd(Math.ceil(json.length / 4) * 4));
  const glb = new ArrayBuffer(28 + chunk.byteLength + 36);
  new Uint32Array(glb, 0, 5).set([0x46546c67, 2, glb.byteLength, chunk.byteLength, 0x4e4f534a]);
  new Uint8Array(glb, 20).set(new Uint8Array(chunk));
  new Uint32Array(glb, 20 + chunk.byteLength, 2).set([36, 0x004e4942]);
  new Float32Array(glb, 28 + chunk.byteLength).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const model = await parseModel('glb', glb);
  expect(new Box3().setFromObject(model).max.toArray()).toEqual([1, 1, 0]);
  disposeModel(model);
});

it('blocks external glTF buffers', async () => {
  await expect(parseModel('gltf', bytes(JSON.stringify(triangle)))).rejects.toThrow(
    'External model resource',
  );
});
