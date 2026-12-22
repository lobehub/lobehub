import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import {
  type BufferGeometry,
  CapsuleGeometry,
  CircleGeometry,
  CylinderGeometry,
  Group,
  type Material,
  type Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  type Object3D,
  RingGeometry,
  SphereGeometry,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

import {
  type CornerRadii,
  loft,
  type ProfilePoint,
  raisedProfile,
  sideBand,
  type Size,
} from './deviceGeometry';
import { cameraLayout } from './deviceModel';
import { picturePlane, type PictureShape } from './screenPicture';

export const FRONT_EDGE = 4;
export const RIM = 4.5;
// Coplanar layers need this much between them not to flicker at the camera's distance.
export const LAYER = 0.6;

export const createMaterials = () => ({
  aluminum: new MeshStandardMaterial({ color: 0xd4_d4_d2, metalness: 1, roughness: 0.34 }),
  band: new MeshStandardMaterial({ color: 0x9c_9c_9b, metalness: 0.2, roughness: 0.6 }),
  black: new MeshPhysicalMaterial({
    clearcoat: 0.45,
    clearcoatRoughness: 0.06,
    color: 0x02_02_03,
    envMapIntensity: 0.22,
    metalness: 0,
    roughness: 0.6,
    specularIntensity: 0.2,
  }),
  element: new MeshPhysicalMaterial({
    color: 0x2a_28_33,
    envMapIntensity: 0.9,
    metalness: 1,
    roughness: 0.12,
  }),
  flash: new MeshPhysicalMaterial({
    clearcoat: 1,
    clearcoatRoughness: 0.15,
    color: 0xe9_e6_dc,
    metalness: 0,
    roughness: 0.5,
  }),
  glass: new MeshPhysicalMaterial({
    clearcoat: 0.35,
    clearcoatRoughness: 0.35,
    color: 0xd0_d0_ce,
    envMapIntensity: 0.8,
    metalness: 0.15,
    roughness: 0.42,
  }),
  hole: new MeshStandardMaterial({ color: 0x06_06_07, envMapIntensity: 0.2, roughness: 0.8 }),
  lensWell: new MeshStandardMaterial({
    color: 0x0b_0b_0d,
    envMapIntensity: 0.4,
    metalness: 0.3,
    roughness: 0.5,
  }),
  polished: new MeshStandardMaterial({ color: 0xdc_dc_da, metalness: 1, roughness: 0.2 }),
});
type Materials = ReturnType<typeof createMaterials>;

export const place = (
  geometry: BufferGeometry,
  material: Material,
  x: number,
  y: number,
  z: number,
) => {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(x, y, z);
  return mesh;
};

const buildLens = (radius: number, materials: Materials) => {
  const group = new Group();
  const height = 11;
  const ringSize = { height: radius * 2, radius, width: radius * 2 };
  const top = height + LAYER;
  const dome = new SphereGeometry(radius * 0.3, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2);
  dome.rotateX(Math.PI / 2);
  dome.scale(1, 1, 0.35);
  group.add(
    new Mesh(loft(ringSize, raisedProfile(height, 1.2, 2.4)), materials.polished),
    place(new CircleGeometry(radius * 0.875, 64), materials.black, 0, 0, top),
    place(
      new RingGeometry(radius * 0.52, radius * 0.56, 64),
      materials.lensWell,
      0,
      0,
      top + LAYER,
    ),
    place(new CircleGeometry(radius * 0.4, 64), materials.lensWell, 0, 0, top + LAYER),
    place(dome, materials.element, 0, 0, top + LAYER * 2),
  );
  return group;
};

export const buildCameras = (
  body: Pick<DeviceBody, 'model' | 'width'>,
  unibody: boolean,
  materials: Materials,
) => {
  const { bump, flash, lenses, lensRadius, scanner } = cameraLayout(body);
  const group = new Group();
  const bumpHeight = bump ? (unibody ? 13 : 7) : 0;
  if (bump) {
    group.add(
      place(
        loft(bump, unibody ? raisedProfile(bumpHeight, 8, 5) : raisedProfile(bumpHeight, 2, 4)),
        unibody ? materials.aluminum : materials.glass,
        bump.x + bump.width / 2,
        -(bump.y + bump.height / 2),
        0,
      ),
    );
  }
  for (const { x, y } of lenses) {
    const lens = buildLens(lensRadius, materials);
    lens.position.set(x, -y, bumpHeight);
    group.add(lens);
  }
  const inBump = flash && bump && flash.x < bump.x + bump.width;
  const spot = lensRadius * 0.44;
  if (flash) {
    const z = (inBump ? bumpHeight : 0) + LAYER * 2;
    group.add(
      place(new CircleGeometry(spot, 48), materials.flash, flash.x, -flash.y, z),
      place(
        new RingGeometry(spot * 0.94, spot * 1.06, 48),
        materials.band,
        flash.x,
        -flash.y,
        z + LAYER,
      ),
    );
  }
  if (scanner) {
    const z = bumpHeight + LAYER * 2;
    group.add(place(new CircleGeometry(spot, 48), materials.black, scanner.x, -scanner.y, z));
  }
  if (flash && scanner) {
    const y = -(flash.y + scanner.y) / 2;
    const z = bumpHeight + LAYER * 2;
    group.add(place(new CircleGeometry(spot * 0.13, 16), materials.hole, flash.x, y, z));
  }
  return group;
};

export const buildButtons = (
  body: Pick<DeviceBody, 'buttons' | 'height' | 'width'>,
  thickness: number,
  material: Material,
) =>
  body.buttons.map(({ length, offset, side }) => {
    const protrusion = 4;
    const across = thickness * 0.3;
    const centre = offset + length / 2;
    if (side === 'top') {
      const geometry = new RoundedBoxGeometry(length, protrusion * 2, across, 6, protrusion);
      return place(geometry, material, centre - body.width / 2, body.height / 2, 0);
    }
    const geometry = new RoundedBoxGeometry(protrusion * 2, length, across, 6, protrusion);
    const x = ((side === 'left' ? -1 : 1) * body.width) / 2;
    return place(geometry, material, x, body.height / 2 - centre, 0);
  });

export const buildAntennaBands = (
  body: DeviceBody,
  profile: ProfilePoint[],
  material: Material,
) => {
  const y = body.height / 2 - body.radius * 1.25;
  return [y, -y].flatMap((height) =>
    [0, Math.PI].map((turn) => {
      const facing = turn
        ? profile
            .map(({ inset, normal: [out, forward], z }): ProfilePoint => ({
              inset,
              normal: [out, -forward],
              z: -z,
            }))
            .reverse()
        : profile;
      const band = place(sideBand(body.width, 4, facing), material, 0, height, 0);
      band.rotation.y = turn;
      return band;
    }),
  );
};

export const buildBottom = (body: Pick<DeviceBody, 'height'>, material: Material) => {
  const y = -body.height / 2;
  const port = place(new CapsuleGeometry(5.5, 40, 6, 24), material, 0, y + 5, 0);
  port.rotation.z = Math.PI / 2;
  const holes = [-1, 1].flatMap((side) =>
    [0, 1, 2, 3, 4].map((index) =>
      place(new CylinderGeometry(3.4, 3.4, 1, 20), material, side * (58 + index * 13), y, 0),
    ),
  );
  return [port, ...holes];
};

/** Part of a display: `u` is the share of the picture's width it shows. */
export interface ScreenSurface {
  height: number;
  /** Where the display is in the body; `mesh` itself may be on its way there. */
  home: Matrix4;
  /** Drawn itself, or only the place of a part that `pictureMoved` draws. */
  mesh: Object3D;
  u: [from: number, to: number];
  width: number;
}

export interface DeviceModel {
  dispose: () => void;
  group: Group;
  /** The surfaces the picture is on, which take touches. */
  readonly lit: ScreenSurface[];
  /** Opaque parts that can come between the eye and the picture. */
  occluders: Mesh[];
  /** The display the picture is on, as a whole. */
  readonly picture: PictureShape;
  /** To be told once the `lit` surfaces have been placed. */
  pictureMoved?: () => void;
  /** The box to fit in view; `front` is how far it reaches toward the eye. */
  readonly view: { front: number; height: number; width: number };
}

export const buildScreen = (
  { height, width }: Pick<Size, 'height' | 'width'>,
  u: ScreenSurface['u'],
  material: Material,
  at: [x: number, y: number, z: number],
): ScreenSurface => {
  const mesh = place(picturePlane(width, height, u), material, ...at);
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  return { height, home: mesh.matrix.clone(), mesh, u, width };
};

export const evenCorners = (radius: number): CornerRadii => [radius, radius, radius, radius];

export const castShadows = (group: Object3D, except: ScreenSurface[]) => {
  group.traverse((object) => {
    if (!(object instanceof Mesh) || except.some(({ mesh }) => mesh === object)) return;
    object.castShadow = true;
    object.receiveShadow = true;
  });
};

export const disposeAll = (group: Object3D, materials: Material[]) => {
  group.traverse((object) => {
    if (object instanceof Mesh) object.geometry.dispose();
  });
  for (const material of materials) material.dispose();
};
