import {
  AnimationClip,
  Bone,
  BufferAttribute,
  Group,
  MathUtils,
  MeshPhysicalMaterial,
  PlaneGeometry,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  Texture,
  Uint16BufferAttribute,
  Vector3,
  VectorKeyframeTrack,
} from 'three';

import type { AppleModel } from './appleModel';

const FPS = 24;
const FRONT = 0.25;
const BACK = -0.28;
const HALF = { height: 11.8, width: 8.24 };
const INNER = { height: 11.08, width: 15.8 };
const OUTER = { height: 11.22, width: 7.74, x: -4.1 };
const BEND = 0.7;
const STRIPS = 10;
const HINGE = new Vector3(0, 0, 1);

/** Lying on its back like Xcode's: the plane's width along x, its height along z, facing ±y. */
const plane = (width: number, height: number, x: number, y: number, columns = 1) => {
  const geometry = new PlaneGeometry(width, height, columns, 1);
  geometry.rotateX(-Math.PI / 2);
  if (y < 0) geometry.rotateZ(Math.PI);
  return geometry.translate(x, y, 0);
};

/**
 * The structure of Xcode's foldable in a few triangles: two halves and a display that bends over
 * `STRIPS` bones, with the left half closing onto the right one in frames 130 to 250.
 */
export const createAppleModel = ({ closes = 180 } = {}): AppleModel => {
  const root = new Bone();
  root.name = 'root';
  const left = new Bone();
  left.name = 'left';
  const right = new Bone();
  right.name = 'right';
  const strips = Array.from({ length: STRIPS }, (_, index) => {
    const strip = new Bone();
    strip.name = `strip${index}`;
    return strip;
  });
  const at = (strip: number) => -BEND + (2 * BEND * (strip + 0.5)) / STRIPS;
  const bones = [root, left, ...strips, right];
  root.add(left, ...strips, right);
  for (const bone of [left, right]) bone.position.set(0, FRONT, 0);
  for (const [index, strip] of strips.entries()) strip.position.set(at(index), FRONT, 0);

  /** Where a point `x` along the display is, and how far it is turned, with the left half at `angle`. */
  const bent = (x: number, angle: number) => {
    const turned = MathUtils.degToRad(-angle) * MathUtils.clamp((BEND - x) / (2 * BEND), 0, 1);
    const point = new Vector3(BEND, FRONT, 0);
    const step = 0.01;
    for (let from = BEND; from > x; from -= step) {
      const length = Math.min(step, from - x);
      const turn = MathUtils.degToRad(-angle) * MathUtils.clamp((BEND - from) / (2 * BEND), 0, 1);
      point.x -= Math.cos(turn) * length;
      point.y -= Math.sin(turn) * length;
    }
    return { point, turned };
  };

  const times: number[] = [];
  const keys = new Map([left, ...strips].map((bone) => [bone, { at: [], turn: [] } as Keys]));
  for (let frame = 0; frame <= 380; frame += 2) {
    const closing = frame >= 130 && frame <= 250 ? ((frame - 130) / 120) * closes : 0;
    times.push(frame / FPS);
    for (const [bone, key] of keys) {
      const rest = bone === left ? -BEND : at(strips.indexOf(bone));
      const { point, turned } = bent(rest, closing);
      const turn = new Quaternion().setFromAxisAngle(HINGE, turned);
      // The bone of the half sits at the hinge, not where the bend ends.
      if (bone === left) point.add(new Vector3(BEND, 0, 0).applyQuaternion(turn));
      key.at.push(...point.toArray());
      key.turn.push(...turn.toArray());
    }
  }
  const clip = new AnimationClip(
    'Animation',
    -1,
    [...keys].flatMap(([{ name }, key]) => [
      new VectorKeyframeTrack(`${name}.position`, times, key.at),
      new QuaternionKeyframeTrack(`${name}.quaternion`, times, key.turn),
    ]),
  );

  const group = new Group();
  group.add(root);
  group.updateMatrixWorld(true);
  const skeleton = new Skeleton(bones);
  Object.assign(group, { skeleton });

  const skinned = (
    geometry: PlaneGeometry,
    glows: boolean,
    boneAt: (x: number) => Bone,
  ): SkinnedMesh => {
    const { position } = geometry.attributes;
    const index: number[] = [];
    const weight: number[] = [];
    for (let vertex = 0; vertex < position.count; vertex++) {
      index.push(bones.indexOf(boneAt(position.getX(vertex))), 0, 0, 0);
      weight.push(1, 0, 0, 0);
    }
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(index, 4));
    geometry.setAttribute('skinWeight', new BufferAttribute(new Float32Array(weight), 4));
    const mesh = new SkinnedMesh(
      geometry,
      new MeshPhysicalMaterial(glows ? { emissive: 0xff_ff_ff, emissiveMap: new Texture() } : {}),
    );
    group.add(mesh);
    mesh.bind(skeleton);
    return mesh;
  };

  const inner = plane(INNER.width, INNER.height, 0, FRONT, STRIPS + 3);
  const { position } = inner.attributes;
  // The ends of the two flat halves, and one column at each strip between them.
  const places = [-INNER.width / 2, -BEND, ...strips.map((_, index) => at(index)), BEND];
  for (let vertex = 0; vertex < position.count; vertex++)
    position.setX(vertex, places[vertex % (STRIPS + 4)] ?? INNER.width / 2);
  skinned(inner, true, (x) => {
    if (Math.abs(x) > at(STRIPS - 1) + 0.01) return x < 0 ? left : right;
    return strips.reduce((best, strip, index) =>
      Math.abs(at(index) - x) < Math.abs(at(strips.indexOf(best)) - x) ? strip : best,
    );
  });
  skinned(plane(OUTER.width, OUTER.height, OUTER.x, BACK), true, () => left);
  for (const [bone, side] of [
    [left, -1],
    [right, 1],
  ] as const)
    skinned(plane(HALF.width, HALF.height, (side * HALF.width) / 2, BACK), false, () => bone);

  return { clip, fps: FPS, group, skeleton };
};

interface Keys {
  at: number[];
  turn: number[];
}
