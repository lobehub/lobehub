import { BufferAttribute, BufferGeometry, type Material, Mesh, Vector3 } from 'three';

import type { ScreenSurface } from './deviceParts';

/**
 * Draws a picture that bends. Its `parts`, side by side from left to right in one parent, are flat;
 * the sheet runs through them, meeting halfway where two do not quite touch.
 */
export const createPictureSheet = (parts: ScreenSurface[], material: Material) => {
  const edges = parts.length + 1;
  const position = new BufferAttribute(new Float32Array(edges * 2 * 3), 3);
  const normal = new BufferAttribute(new Float32Array(edges * 2 * 3), 3);
  const uv = new BufferAttribute(new Float32Array(edges * 2 * 2), 2);
  const index: number[] = [];
  for (let edge = 0; edge < edges; edge++) {
    const u = edge ? parts[edge - 1].u[1] : parts[0].u[0];
    const top = edge * 2;
    uv.setXY(top, u, 1);
    uv.setXY(top + 1, u, 0);
    if (edge) index.push(top - 2, top - 1, top, top, top - 1, top + 1);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', position);
  geometry.setAttribute('normal', normal);
  geometry.setAttribute('uv', uv);
  geometry.setIndex(index);

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;

  const corner = new Vector3();
  const other = new Vector3();
  const facing = new Vector3();
  const at = (part: ScreenSurface, side: -1 | 1, up: -1 | 1, into: Vector3) =>
    into.set((side * part.width) / 2, (up * part.height) / 2, 0).applyMatrix4(part.mesh.matrix);

  /** Follows the parts to where they are now. */
  const update = () => {
    for (let edge = 0; edge < edges; edge++) {
      const before = parts[edge - 1];
      const after = parts[edge];
      facing.set(0, 0, 0);
      for (const part of [before, after])
        if (part) facing.add(other.setFromMatrixColumn(part.mesh.matrix, 2));
      facing.normalize();
      for (const [row, up] of ([1, -1] as const).entries()) {
        if (before) at(before, 1, up, corner);
        if (after) at(after, -1, up, before ? other : corner);
        if (before && after) corner.lerp(other, 0.5);
        position.setXYZ(edge * 2 + row, corner.x, corner.y, corner.z);
        normal.setXYZ(edge * 2 + row, facing.x, facing.y, facing.z);
      }
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
  };
  return { mesh, update };
};
