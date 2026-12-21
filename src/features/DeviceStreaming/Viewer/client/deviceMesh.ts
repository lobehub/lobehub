import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import {
  type BufferGeometry,
  CapsuleGeometry,
  CircleGeometry,
  CylinderGeometry,
  Group,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  RingGeometry,
  SphereGeometry,
  type Texture,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

import {
  edgeProfile,
  flatPanel,
  loft,
  type ProfilePoint,
  raisedProfile,
  sideBand,
} from './deviceGeometry';
import { cameraLayout, deviceForm } from './deviceModel';

const FRONT_EDGE = 4;
const RIM = 4.5;
// Coplanar layers need this much between them not to flicker at the camera's distance.
const LAYER = 0.6;

const createMaterials = () => ({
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

const place = (geometry: BufferGeometry, material: Material, x: number, y: number, z: number) => {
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

const buildCameras = (body: DeviceBody, unibody: boolean, materials: Materials) => {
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

const buildButtons = (body: DeviceBody, thickness: number, material: Material) =>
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

const buildAntennaBands = (body: DeviceBody, profile: ProfilePoint[], material: Material) => {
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

const buildBottom = (body: DeviceBody, material: Material) => {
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

/**
 * The device in points, centred on the origin with its screen facing +z and `texture` on it.
 * `screenZ` is the plane of the picture.
 */
export const buildDevice = (body: DeviceBody, texture: Texture) => {
  const { height, homeButton, model, radius, screen, width } = body;
  const { backEdge, backPanel, glassBack, thickness } = deviceForm(body);
  const materials = createMaterials();
  const picture = new MeshBasicMaterial({ map: texture, toneMapped: false });
  const face = thickness / 2;
  const group = new Group();

  const profile = edgeProfile(thickness, FRONT_EDGE, backEdge);
  const front = { height: height - RIM * 2, radius: radius - RIM, width: width - RIM * 2 };
  group.add(
    new Mesh(loft({ height, radius, width }, profile), materials.aluminum),
    place(loft(front, raisedProfile(1.6, 0.1, 1.4)), materials.black, 0, 0, face),
  );

  const screenZ = face + 1.6 + LAYER;
  const screenGeometry = flatPanel(screen);
  const position = screenGeometry.getAttribute('position');
  const uv = screenGeometry.getAttribute('uv');
  for (let index = 0; index < position.count; index++) {
    const x = position.getX(index) / screen.width + 0.5;
    uv.setXY(index, x, position.getY(index) / screen.height + 0.5);
  }
  group.add(
    place(
      screenGeometry,
      picture,
      screen.x + screen.width / 2 - width / 2,
      height / 2 - screen.y - screen.height / 2,
      screenZ,
    ),
  );
  if (homeButton) {
    const outer = homeButton.diameter / 2;
    const ring = new RingGeometry(outer - 1.5, outer, 64);
    group.add(place(ring, materials.band, 0, height / 2 - homeButton.y, screenZ));
  }

  const back = new Group();
  back.rotation.y = Math.PI;
  back.position.z = -face;
  if (glassBack) {
    const inset = backPanel ?? {
      bottom: backEdge,
      radius: radius - backEdge,
      side: backEdge,
      top: backEdge,
    };
    const size = {
      height: height - inset.top - inset.bottom,
      radius: inset.radius,
      width: width - inset.side * 2,
    };
    const y = (inset.bottom - inset.top) / 2;
    back.add(place(loft(size, raisedProfile(0.9, 0.1, 0.8)), materials.glass, 0, y, 0));
  }
  const cameras = buildCameras(body, !!backPanel, materials);
  cameras.position.set(-width / 2, height / 2, backPanel ? 0 : 0.9);
  back.add(cameras);
  group.add(back);

  group.add(
    ...buildButtons(body, thickness, materials.aluminum),
    ...buildBottom(body, materials.hole),
  );
  if (!homeButton && !model.startsWith('iPad'))
    group.add(...buildAntennaBands(body, profile, materials.band));

  group.traverse((object) => {
    if (!(object instanceof Mesh) || object.material === picture) return;
    object.castShadow = true;
    object.receiveShadow = true;
  });

  return {
    dispose: () => {
      group.traverse((object) => {
        if (object instanceof Mesh) object.geometry.dispose();
      });
      for (const material of Object.values(materials)) material.dispose();
      picture.dispose();
    },
    group,
    screenZ,
  };
};
