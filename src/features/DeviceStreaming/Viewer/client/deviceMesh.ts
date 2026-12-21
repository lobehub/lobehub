import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import {
  CapsuleGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  RingGeometry,
  Shape,
  ShapeGeometry,
  type Texture,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

import { bodyThickness, cameraLayout } from './deviceModel';

const EDGE_BEVEL = 6;
const RIM = 5;
const CURVE_SEGMENTS = 32;
// Coplanar layers need this much between them not to flicker at the camera's distance.
const LAYER = 0.6;

const roundedRect = (width: number, height: number, radius: number) => {
  const r = Math.max(0.01, Math.min(radius, width / 2, height / 2));
  const x = width / 2;
  const y = height / 2;
  return new Shape()
    .moveTo(-x + r, -y)
    .lineTo(x - r, -y)
    .absarc(x - r, -y + r, r, -Math.PI / 2, 0, false)
    .lineTo(x, y - r)
    .absarc(x - r, y - r, r, 0, Math.PI / 2, false)
    .lineTo(-x + r, y)
    .absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false)
    .lineTo(-x, -y + r)
    .absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
};

const slab = (width: number, height: number, radius: number, depth: number, bevel: number) => {
  const geometry = new ExtrudeGeometry(
    roundedRect(width - bevel * 2, height - bevel * 2, radius - bevel),
    {
      bevelEnabled: true,
      bevelSegments: 6,
      bevelSize: bevel,
      bevelThickness: bevel,
      curveSegments: CURVE_SEGMENTS,
      depth: depth - bevel * 2,
    },
  );
  geometry.translate(0, 0, -depth / 2 + bevel);
  return geometry;
};

const screenGeometry = ({ height, radius, width }: DeviceBody['screen']) => {
  const geometry = new ShapeGeometry(roundedRect(width, height, radius), CURVE_SEGMENTS);
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  for (let index = 0; index < position.count; index++) {
    uv.setXY(index, position.getX(index) / width + 0.5, position.getY(index) / height + 0.5);
  }
  return geometry;
};

const createMaterials = () => ({
  back: new MeshPhysicalMaterial({
    clearcoat: 0.5,
    clearcoatRoughness: 0.45,
    color: 0x7c_7d_83,
    metalness: 0.75,
    roughness: 0.48,
  }),
  bezel: new MeshStandardMaterial({
    color: 0x02_02_03,
    envMapIntensity: 0.12,
    metalness: 0,
    roughness: 0.6,
  }),
  dark: new MeshStandardMaterial({
    color: 0x04_04_06,
    envMapIntensity: 0.12,
    metalness: 0,
    roughness: 0.4,
  }),
  flash: new MeshStandardMaterial({
    color: 0xa8_9a_78,
    envMapIntensity: 0.3,
    metalness: 0,
    roughness: 0.6,
  }),
  glass: new MeshPhysicalMaterial({
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    color: 0x03_04_08,
    envMapIntensity: 0.18,
    metalness: 0,
    roughness: 0.08,
  }),
  glint: new MeshBasicMaterial({ color: 0xc9_d6_ff, opacity: 0.55, transparent: true }),
  iris: new MeshStandardMaterial({
    color: 0x14_20_42,
    envMapIntensity: 0.6,
    metalness: 0.6,
    roughness: 0.25,
  }),
  metal: new MeshStandardMaterial({ color: 0xa4_a5_aa, metalness: 1, roughness: 0.32 }),
});
type Materials = ReturnType<typeof createMaterials>;

const at = (mesh: Mesh, x: number, y: number, z: number) => {
  mesh.position.set(x, y, z);
  return mesh;
};

const buildCameras = (model: string, materials: Materials) => {
  const { bump, flash, lenses, lensRadius, scanner } = cameraLayout(model);
  const group = new Group();
  const bumpHeight = bump ? 8 : 0;
  if (bump) {
    const mesh = new Mesh(
      slab(bump.width, bump.height, bump.radius, bumpHeight * 2, 4),
      materials.back,
    );
    group.add(at(mesh, bump.x + bump.width / 2, -(bump.y + bump.height / 2), 0));
  }
  const disc = (radius: number, depth: number, material: Material) => {
    const mesh = new Mesh(new CylinderGeometry(radius, radius, depth, 48), material);
    mesh.rotation.x = Math.PI / 2;
    return mesh;
  };
  for (const { x, y } of lenses) {
    const ringDepth = 10;
    const top = bumpHeight + ringDepth;
    const layers: Array<[number, Material]> = [
      [0.88, materials.glass],
      [0.56, materials.dark],
      [0.44, materials.iris],
      [0.27, materials.dark],
    ];
    group.add(
      at(disc(lensRadius, ringDepth, materials.metal), x, -y, bumpHeight + ringDepth / 2),
      ...layers.map(([share, material], index) =>
        at(disc(lensRadius * share, 1, material), x, -y, top + LAYER * (index + 1)),
      ),
      at(
        disc(lensRadius * 0.07, 1, materials.glint),
        x - lensRadius * 0.17,
        -y + lensRadius * 0.17,
        top + LAYER * (layers.length + 1),
      ),
    );
  }
  if (flash) {
    group.add(
      at(disc(lensRadius * 0.36, 1, materials.metal), flash.x, -flash.y, bumpHeight),
      at(disc(lensRadius * 0.31, 1, materials.flash), flash.x, -flash.y, bumpHeight + LAYER),
    );
  }
  if (scanner)
    group.add(at(disc(lensRadius * 0.36, 1, materials.glass), scanner.x, -scanner.y, bumpHeight));
  return group;
};

const buildButtons = (body: DeviceBody, thickness: number, material: Material) =>
  body.buttons.map(({ length, offset, side }) => {
    const protrusion = 4;
    const across = thickness * 0.3;
    const centre = offset + length / 2;
    if (side === 'top') {
      const geometry = new RoundedBoxGeometry(length, protrusion * 2, across, 4, protrusion);
      return at(new Mesh(geometry, material), centre - body.width / 2, body.height / 2, 0);
    }
    const geometry = new RoundedBoxGeometry(protrusion * 2, length, across, 4, protrusion);
    const x = ((side === 'left' ? -1 : 1) * body.width) / 2;
    return at(new Mesh(geometry, material), x, body.height / 2 - centre, 0);
  });

export const buildDevice = (body: DeviceBody, texture: Texture) => {
  const { height, homeButton, model, radius, screen, width } = body;
  const materials = createMaterials();
  const picture = new MeshBasicMaterial({ map: texture, toneMapped: false });
  const thickness = bodyThickness(body);
  const face = thickness / 2;
  const group = new Group();

  group.add(new Mesh(slab(width, height, radius, thickness, EDGE_BEVEL), materials.metal));
  const panel = () =>
    new ShapeGeometry(roundedRect(width - RIM * 2, height - RIM * 2, radius - RIM), CURVE_SEGMENTS);
  const back = at(new Mesh(panel(), materials.back), 0, 0, -face - LAYER);
  back.rotation.y = Math.PI;
  group.add(at(new Mesh(panel(), materials.bezel), 0, 0, face + LAYER), back);

  const screenZ = face + LAYER * 2;
  group.add(
    at(
      new Mesh(screenGeometry(screen), picture),
      screen.x + screen.width / 2 - width / 2,
      height / 2 - screen.y - screen.height / 2,
      screenZ,
    ),
  );
  if (homeButton) {
    const outer = homeButton.diameter / 2;
    const ring = new Mesh(new RingGeometry(outer - 3, outer, 64), materials.metal);
    group.add(at(ring, 0, height / 2 - homeButton.y, screenZ));
  }
  group.add(...buildButtons(body, thickness, materials.metal));

  const port = new Mesh(new CapsuleGeometry(5, 38, 6, 24), materials.dark);
  port.rotation.z = Math.PI / 2;
  group.add(at(port, 0, -height / 2 + 4, 0));

  const cameras = buildCameras(model, materials);
  cameras.rotation.y = Math.PI;
  cameras.position.set(width / 2, height / 2, -face - LAYER);
  group.add(cameras);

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
