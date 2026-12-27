import { Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { buildAppleFoldable } from './appleFoldable';
import { createAppleModel } from './appleModel.fixture';
import type { ScreenSurface } from './deviceParts';
import type { FoldableBody } from './foldableMesh';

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

const build = (model = createAppleModel()) => {
  const picture = new MeshBasicMaterial();
  const device = buildAppleFoldable(duo, model, picture);
  const pose = (angle: number, display: 'inner' | 'outer') => {
    device.showOn(display);
    device.pose(angle, 0);
    device.group.updateMatrixWorld(true);
    device.pictureMoved?.();
  };
  return { device, picture, pose };
};

const facing = ({ home, mesh }: ScreenSurface) =>
  new Vector3(0, 0, 1).transformDirection(mesh.parent!.matrixWorld.clone().multiply(home));

const edge = ({ height, mesh, width }: ScreenSurface, side: -1 | 1) =>
  new Vector3((side * width) / 2, height / 2, 0).applyMatrix4(mesh.matrixWorld);

describe('buildAppleFoldable', () => {
  it('shows the whole picture across the open display, at its size', () => {
    const { device, pose } = build();
    pose(180, 'inner');

    const { lit } = device;
    expect(lit[0].u[0]).toBe(0);
    expect(lit.at(-1)!.u[1]).toBe(1);
    for (const [index, { u }] of lit.entries()) if (index) expect(u[0]).toBe(lit[index - 1].u[1]);
    expect(lit.reduce((sum, { width }) => sum + width, 0)).toBeCloseTo(951, 3);
    expect(edge(lit.at(-1)!, 1).x - edge(lit[0], -1).x).toBeCloseTo(951, 3);
    for (const surface of lit) expect(facing(surface).z).toBeCloseTo(1, 5);
  });

  it.each([150, 120, 90])('bends the picture with the hinge at %i degrees', (angle) => {
    const { device, pose } = build();
    pose(angle, 'inner');

    const { lit } = device;
    const opening = Math.PI - facing(lit[0]).angleTo(facing(lit.at(-1)!));
    expect((opening * 180) / Math.PI).toBeCloseTo(angle, 1);
    for (const [index, surface] of lit.entries())
      if (index) expect(edge(surface, -1).distanceTo(edge(lit[index - 1], 1))).toBeLessThan(2);
  });

  it('faces the outer display to the eye once closed', () => {
    const { device, pose } = build();
    pose(0, 'outer');

    expect(device.lit).toHaveLength(1);
    expect(device.lit[0]).toMatchObject({ height: 678, u: [0, 1], width: 466 });
    expect(facing(device.lit[0]).z).toBeCloseTo(1, 5);
  });

  it('draws the picture on the lit display only', () => {
    const { device, picture, pose } = build();
    const shown = () => {
      let count = 0;
      device.group.traverse((part) => {
        if (part instanceof Mesh && part.material === picture && part.visible) count++;
      });
      return count;
    };
    pose(0, 'outer');
    expect(shown()).toBe(1);
    pose(180, 'inner');
    expect(shown()).toBe(1);
  });

  it('refuses a model with a hinge that does not close', () => {
    expect(() => build(createAppleModel({ closes: 90 }))).toThrow('hinge');
  });
});
