import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import { Box3, Mesh, MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { buildAppleFoldable } from './appleFoldable';
import { createAppleModel } from './appleModel.fixture';
import { arrangeDevice, type Arrangement, FIELD_OF_VIEW } from './deviceArrangement';
import { buildDevice } from './deviceMesh';
import type { ScreenSurface } from './deviceParts';
import { buildFoldable, type FoldableBody } from './foldableMesh';

const glass = new MeshBasicMaterial();
const phone: DeviceBody = {
  buttons: [{ length: 101, offset: 262, side: 'right' }],
  height: 910,
  model: 'iPhone 17 Pro',
  radius: 80,
  screen: { height: 874, radius: 62, width: 402, x: 18, y: 18 },
  width: 438,
};
const homeButtonPhone: DeviceBody = {
  buttons: [{ length: 68, offset: 188, side: 'left' }],
  height: 889,
  homeButton: { diameter: 67, y: 832.5 },
  model: 'iPhone SE (3rd generation)',
  radius: 61,
  screen: { height: 667, radius: 0, width: 375, x: 28, y: 111 },
  width: 431,
};
const duo: FoldableBody = {
  buttons: [{ length: 113, offset: 202, side: 'right' }],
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

const STAGES = [
  { height: 860, width: 480 },
  { height: 860, width: 430 },
  { height: 600, width: 852 },
];
const steps = Array.from({ length: 101 }, (_, index) => index / 100);

const setup = (
  body: DeviceBody | FoldableBody,
  angle = 0,
  towardOuter = 0,
  unfolded = angle > 60,
  build = buildFoldable,
) => {
  const foldable = body.fold ? build(body as FoldableBody, glass) : undefined;
  foldable?.showOn(unfolded ? 'inner' : 'outer');
  const device = foldable ?? buildDevice(body, glass);
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 100, 20_000);
  const at = (progress: number, size = STAGES[0], rest: Partial<Arrangement> = {}) => {
    arrangeDevice({
      camera,
      device,
      fold: foldable && { angle, model: foldable, towardOuter, unfolded },
      insetBottom: body.fold ? 48 : 0,
      progress,
      size,
      turned: { pitch: 0, yaw: 0 },
      ...rest,
    });
    device.group.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
  };
  return { at, camera, device };
};

const buildXcodes: typeof buildFoldable = (body, picture) =>
  buildAppleFoldable(body, createAppleModel(), picture);

const corners = ({ height, mesh, width }: ScreenSurface) =>
  [-1, 1].flatMap((x) =>
    [-1, 1].map((y) =>
      new Vector3((x * width) / 2, (y * height) / 2, 0).applyMatrix4(mesh.matrixWorld),
    ),
  );

const CASES = [
  { name: 'a phone', scene: () => setup(phone) },
  { name: 'a phone with a home button', scene: () => setup(homeButtonPhone) },
  { name: 'a closed foldable', scene: () => setup(duo, 0) },
  { name: 'a foldable left ajar', scene: () => setup(duo, 30) },
  { name: 'a foldable turned to its outer display', scene: () => setup(duo, 55, 1) },
  { name: 'a half-open foldable on its outer display', scene: () => setup(duo, 90, 1, false) },
  { name: 'a half-open foldable', scene: () => setup(duo, 90) },
  { name: 'a foldable at 120 degrees', scene: () => setup(duo, 120) },
  { name: 'an open foldable', scene: () => setup(duo, 180) },
  { name: "Xcode's foldable closed", scene: () => setup(duo, 0, 0, false, buildXcodes) },
  { name: "Xcode's foldable ajar", scene: () => setup(duo, 55, 1, false, buildXcodes) },
  { name: "Xcode's foldable half open", scene: () => setup(duo, 90, 0, true, buildXcodes) },
  { name: "Xcode's foldable open", scene: () => setup(duo, 180, 0, true, buildXcodes) },
];

describe.each(CASES)('arrangeDevice with $name', ({ scene }) => {
  it('starts exactly where the flat picture is and covers the whole body', () => {
    const { at, camera, device } = scene();
    for (const size of STAGES) {
      at(0, size);
      const points = device.lit.flatMap(corners).map((point) => point.project(camera));
      const { height, width } = device.picture;
      const scale = Math.min(size.width / width, size.height / height);
      const across = (width * scale) / size.width;
      const up = (height * scale) / size.height;
      expect(Math.max(...points.map(({ x }) => x))).toBeCloseTo(across, 4);
      expect(Math.min(...points.map(({ x }) => x))).toBeCloseTo(-across, 4);
      expect(Math.max(...points.map(({ y }) => y))).toBeCloseTo(up, 4);
      expect(Math.min(...points.map(({ y }) => y))).toBeCloseTo(-up, 4);

      device.group.traverse((part) => {
        if (!(part instanceof Mesh) || part.material === glass) return;
        const box = new Box3().setFromObject(part);
        for (const x of [box.min.x, box.max.x])
          for (const y of [box.min.y, box.max.y]) {
            const seen = new Vector3(x, y, box.max.z).project(camera);
            expect(Math.abs(seen.x)).toBeLessThanOrEqual(across);
            expect(Math.abs(seen.y)).toBeLessThanOrEqual(up);
          }
      });
    }
  });

  it('never lets the body through the picture', () => {
    const { at, device } = scene();
    for (const size of STAGES) {
      for (const progress of steps) {
        at(progress, size);
        for (const surface of device.lit) {
          const seated = surface.mesh.parent!.matrixWorld.clone().multiply(surface.home).invert();
          for (const corner of corners(surface))
            expect(corner.applyMatrix4(seated).z).toBeGreaterThan(-0.01);
        }
      }
    }
  });

  it('keeps the picture in view and turned to the eye', () => {
    const { at, camera, device } = scene();
    for (const size of STAGES) {
      for (const progress of steps) {
        at(progress, size);
        for (const surface of device.lit) {
          const facing = new Vector3(0, 0, 1).transformDirection(surface.mesh.matrixWorld);
          expect(facing.z).toBeGreaterThan(0.48);
          for (const corner of corners(surface))
            expect(Math.abs(corner.project(camera).x)).toBeLessThan(1.03);
        }
      }
    }
  });

  it('moves without a jump', () => {
    const { at, camera, device } = scene();
    for (const size of STAGES) {
      let last: Vector3[] | undefined;
      for (const progress of steps) {
        at(progress, size);
        const seen = device.lit.flatMap(corners).map((point) => point.project(camera));
        for (const [index, point] of seen.entries())
          expect(point.distanceTo(last?.[index] ?? point)).toBeLessThan(0.05);
        last = seen;
      }
    }
  });

  it('ends with the picture in its display', () => {
    const { at, device } = scene();
    at(1);
    for (const { home, mesh } of device.lit)
      for (const [index, value] of mesh.matrix.elements.entries())
        expect(value).toBeCloseTo(home.elements[index], 3);
  });
});
