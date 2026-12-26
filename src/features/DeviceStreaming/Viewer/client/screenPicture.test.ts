import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import { MeshBasicMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { buildDevice } from './deviceMesh';
import type { DeviceModel } from './deviceParts';
import { buildFoldable, type FoldableBody } from './foldableMesh';
import { placePicture } from './screenPicture';

const phone: DeviceBody = {
  buttons: [],
  height: 910,
  model: 'iPhone 17 Pro',
  radius: 80,
  screen: { height: 874, radius: 62, width: 402, x: 18, y: 18 },
  width: 438,
};
const duo: FoldableBody = {
  buttons: [],
  fold: {
    height: 703,
    hingeRadius: 8,
    screen: { height: 669, radius: 55, width: 951, x: 17, y: 17 },
    width: 985,
  },
  height: 706,
  model: 'iPhone Duo',
  radius: 80,
  screen: { height: 678, radius: 59, width: 466, x: 26, y: 14 },
  width: 514,
};
const FLAT_Z = 280;

const place = ({ group, lit, picture }: DeviceModel, seat: number) => {
  group.updateMatrixWorld(true);
  placePicture(lit, { flatZ: FLAT_Z, group, seat, width: picture.width });
  group.updateMatrixWorld(true);
};
/** Where the top of the picture is at the share `x` of its width, on the given surface. */
const top = ({ lit }: DeviceModel, x: number, index = 0) => {
  const { height, mesh, u, width } = lit[index];
  const across = (x - u[0]) / (u[1] - u[0]) - 0.5;
  return new Vector3(across * width, height / 2, 0).applyMatrix4(mesh.matrixWorld);
};
const open = (angle: number) => {
  const model = buildFoldable(duo, new MeshBasicMaterial());
  model.showOn('inner');
  model.pose(angle, 0);
  return model;
};

describe('placePicture', () => {
  it('starts as the flat picture, however the device is turned', () => {
    const model = buildDevice(phone, new MeshBasicMaterial());
    model.group.rotation.set(0.2, -0.5, 0);
    place(model, 0);
    expect(top(model, 0).distanceTo(new Vector3(-201, 437, FLAT_Z))).toBeLessThan(0.01);
    expect(top(model, 1).distanceTo(new Vector3(201, 437, FLAT_Z))).toBeLessThan(0.01);
  });

  it('ends in the display and turns with the device', () => {
    const model = buildDevice(phone, new MeshBasicMaterial());
    model.group.rotation.set(0.2, -0.5, 0);
    place(model, 1);
    const { home, mesh } = model.lit[0];
    for (const [index, value] of mesh.matrix.elements.entries())
      expect(value).toBeCloseTo(home.elements[index], 3);
  });

  it('lays both halves of the inner display side by side', () => {
    const model = open(180);
    model.group.rotation.y = -0.5;
    place(model, 0);
    expect(top(model, 0, 0).distanceTo(new Vector3(-475.5, 334.5, FLAT_Z))).toBeLessThan(0.01);
    expect(top(model, 1, 1).distanceTo(new Vector3(475.5, 334.5, FLAT_Z))).toBeLessThan(0.01);
  });

  it('keeps the halves joined at the hinge all the way', () => {
    for (const angle of [90, 130, 180]) {
      const model = open(angle);
      model.group.rotation.y = -0.5;
      for (let seat = 0; seat <= 1; seat += 0.1) {
        place(model, seat);
        expect(top(model, 0.5, 0).distanceTo(top(model, 0.5, 1))).toBeLessThan(0.01);
      }
    }
  });

  it('hides the display that is off', () => {
    const model = open(180);
    expect(model.lit).toHaveLength(2);
    expect(model.picture.width).toBe(951);
    model.showOn('outer');
    expect(model.lit.map(({ mesh }) => mesh.visible)).toEqual([true]);
    expect(model.picture.width).toBe(466);
  });
});
