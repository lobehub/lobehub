import {
  AdditiveBlending,
  AnimationMixer,
  Box3,
  BoxGeometry,
  Group,
  type Material,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  Object3D,
  type SkinnedMesh,
  Texture,
  Vector3,
} from 'three';

import type { AppleModel } from './appleModel';
import { buildScreen, evenCorners, LAYER, type ScreenSurface } from './deviceParts';
import {
  type FoldableBody,
  type FoldableModel,
  type HeldFoldable,
  hingeLeft,
  holdFoldable,
} from './foldableMesh';
import { createPictureSheet } from './pictureSheet';
import type { PictureShape } from './screenPicture';

// The part of the clip in which the left half closes onto the right one, which holds still.
const OPEN_FRAME = 130;
const DEGREES_PER_FRAME = 1.5;
/** How far the spine reaches out of the closed device, in the model's centimetres. */
const SPINE = 0.36;
const BONE_TOLERANCE = 0.02;
/** Polished metal shows the lights even inside the USB port, unless this keeps them out. */
const METAL_OCCLUSION = 1.8;
/** Glass so clear that only what it reflects is seen. */
const CLEAR = 0.02;
const UP = new Vector3(0, 1, 0);

const isSkinned = (object: Object3D): object is SkinnedMesh => 'isSkinnedMesh' in object;
const physical = ({ material }: Mesh) =>
  material instanceof MeshPhysicalMaterial ? material : undefined;

const boxOf = ({ geometry }: Mesh) => {
  geometry.computeBoundingBox();
  return geometry.boundingBox!;
};

/** The vertices that carry the bend of `display`, one for each place across it, from left to right. */
const bendColumns = (display: SkinnedMesh) => {
  const { position, skinIndex } = display.geometry.attributes;
  const columns = new Map<number, { bone: number; vertex: number; x: number }>();
  for (let vertex = 0; vertex < position.count; vertex++) {
    const x = position.getX(vertex);
    const place = Math.round(x * 1000);
    if (!columns.has(place)) columns.set(place, { bone: skinIndex.getX(vertex), vertex, x });
  }
  const sorted = [...columns.values()].sort((a, b) => a.x - b.x);
  // The flat halves follow one bone each: their two ends are enough.
  const first = sorted[0];
  const last = sorted.at(-1)!;
  return sorted.filter(
    (column, index) =>
      column === first ||
      column === last ||
      (column.bone !== first.bone && column.bone !== last.bone) ||
      (column.bone === first.bone && sorted[index + 1]?.bone !== first.bone) ||
      (column.bone === last.bone && sorted[index - 1]?.bone !== last.bone),
  );
};

const finish = (material: MeshPhysicalMaterial) => {
  if (material.metalness === 1 && material.aoMap) material.aoMapIntensity = METAL_OCCLUSION;
  if (material.opacity > CLEAR) return;
  Object.assign(material, {
    blending: AdditiveBlending,
    depthWrite: false,
    opacity: 1,
    // Added after the tone curve, where the same light counts for more.
    specularIntensity: 0.3,
  });
  material.color.set(0);
};

const disposeMaterial = (material: Material) => {
  for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
  material.dispose();
};

/**
 * The foldable as Xcode's own model of it, in the points and with the hinge of `buildFoldable`:
 * its right half holds still and the left one turns about the y axis. Throws for a model that is
 * not put together like that.
 */
export const buildAppleFoldable = (
  body: FoldableBody,
  { clip, fps, group: model, skeleton }: AppleModel,
  picture: Material,
): FoldableModel => {
  const { fold, screen } = body;
  const meshes: SkinnedMesh[] = [];
  model.traverse((object) => {
    if (isSkinned(object)) meshes.push(object);
  });
  // Only the two displays glow, with a picture that holds their place.
  const displays = meshes
    .filter((mesh) => physical(mesh)?.emissiveMap)
    .sort((a, b) => boxOf(b).max.x - boxOf(a).max.x);
  const [innerDisplay, outerDisplay] = displays;
  if (displays.length !== 2) throw new Error('The device model does not have two displays.');

  for (const mesh of meshes) {
    const material = physical(mesh);
    mesh.frustumCulled = false;
    if (!material) continue;
    finish(material);
    mesh.castShadow = !material.transparent;
    mesh.receiveShadow = true;
  }
  for (const display of displays) {
    const material = physical(display)!;
    material.emissiveMap?.dispose();
    material.emissiveMap = null;
    material.emissive.set(0);
  }

  const innerBox = boxOf(innerDisplay);
  const outerBox = boxOf(outerDisplay);
  const bodyBox = meshes.reduce((box, mesh) => box.union(boxOf(mesh)), new Box3());
  const front = innerBox.max.y;
  const back = outerBox.min.y;
  const scale = fold.screen.width / (innerBox.max.x - innerBox.min.x);

  // The model lies on its back, in centimetres, with the hinge along z.
  const rig = new Group();
  rig.add(model);
  rig.rotation.x = Math.PI / 2;
  rig.scale.setScalar(scale);
  rig.position.z = -front * scale;

  const group = new Group();
  const held = new Group();
  const left = new Group();
  left.matrixAutoUpdate = false;
  group.add(held);
  held.add(rig, left);

  const mixer = new AnimationMixer(model);
  mixer.clipAction(clip).play();
  const setAngle = (angle: number) => {
    mixer.setTime((OPEN_FRAME + (180 - angle) / DEGREES_PER_FRAME) / fps);
    held.updateMatrixWorld(true);
  };

  const columns = bendColumns(innerDisplay);
  const span = columns.at(-1)!.x - columns[0].x;
  const inner = columns.slice(1).map((column, index): ScreenSurface => {
    const before = columns[index];
    const mesh = new Object3D();
    mesh.matrixAutoUpdate = false;
    held.add(mesh);
    return {
      height: fold.screen.height,
      home: new Matrix4(),
      mesh,
      u: [(before.x - columns[0].x) / span, (column.x - columns[0].x) / span],
      width: (column.x - before.x) * scale,
    };
  });

  const points = columns.map(() => new Vector3());
  const intoHeld = new Matrix4();
  const along = new Vector3();
  const out = new Vector3();
  /** Puts the parts of the inner display where the model bends it to. */
  const followBend = () => {
    intoHeld.copy(held.matrixWorld).invert().multiply(innerDisplay.matrixWorld);
    for (const [index, { vertex }] of columns.entries()) {
      innerDisplay.getVertexPosition(vertex, points[index]).applyMatrix4(intoHeld).setY(0);
    }
    for (const [index, { home, mesh }] of inner.entries()) {
      along.subVectors(points[index + 1], points[index]).normalize();
      out.crossVectors(along, UP);
      home.makeBasis(along, UP, out).setPosition(
        points[index]
          .clone()
          .add(points[index + 1])
          .multiplyScalar(0.5)
          .addScaledVector(out, LAYER),
      );
      mesh.matrix.copy(home);
    }
  };

  setAngle(180);
  followBend();
  const leftAtRest = inner[0].home.clone().invert();
  const rightAtRest = inner.at(-1)!.home.clone();

  // A model whose clip does something else would come apart from its picture.
  setAngle(0);
  followBend();
  const closed = new Vector3().setFromMatrixColumn(inner[0].home, 2);
  const still = new Vector3().setFromMatrixPosition(inner.at(-1)!.home);
  if (
    closed.z > -1 + BONE_TOLERANCE ||
    still.distanceTo(new Vector3().setFromMatrixPosition(rightAtRest)) > 1
  )
    throw new Error('The hinge of the device model does not move as expected.');

  const sheet = createPictureSheet(inner, picture);
  held.add(sheet.mesh);

  const outerMiddle = outerBox.getCenter(new Vector3());
  const outerSide = new Group();
  outerSide.rotation.y = Math.PI;
  left.add(outerSide);
  const outer = buildScreen(screen, [0, 1], picture, [
    -outerMiddle.x * scale,
    -outerMiddle.z * scale,
    (front - back) * scale + LAYER,
  ]);
  outerSide.add(outer.mesh);

  // Stands in for the many parts of each half when a pointer is over it.
  const size = {
    depth: (front - back) * scale,
    halfWidth: bodyBox.max.x * scale,
    spine: SPINE * scale,
  };
  const height = (bodyBox.max.z - bodyBox.min.z) * scale;
  const blocker = new MeshBasicMaterial();
  const occluders = [left, held].map((parent, index) => {
    const mesh = new Mesh(new BoxGeometry(size.halfWidth, height, size.depth - LAYER * 4), blocker);
    mesh.position.set(((index ? 1 : -1) * size.halfWidth) / 2, 0, -size.depth / 2);
    mesh.visible = false;
    parent.add(mesh);
    return mesh;
  });

  const shapes: Record<'inner' | 'outer', PictureShape> = {
    inner: {
      height: fold.screen.height,
      radius: evenCorners(fold.screen.radius),
      width: fold.screen.width,
    },
    outer: {
      height: screen.height,
      radius: hingeLeft(screen.radius, fold.hingeRadius),
      width: screen.width,
    },
  };

  let lit = [outer];
  let shape = shapes.outer;
  let view: HeldFoldable['view'] = { front: size.depth, height, width: size.halfWidth };
  let posed: number | undefined;
  return {
    dispose: () => {
      mixer.uncacheRoot(model);
      skeleton.dispose();
      blocker.dispose();
      group.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        if (isSkinned(object)) for (const part of [object.material].flat()) disposeMaterial(part);
      });
    },
    group,
    get lit() {
      return lit;
    },
    occluders,
    get picture() {
      return shape;
    },
    pictureMoved: sheet.update,
    pose: (angle, towardOuter) => {
      view = holdFoldable(held, angle, towardOuter, { ...size, height }).view;
      if (angle === posed) return;
      posed = angle;
      setAngle(MathUtils.clamp(angle, 0, 180));
      followBend();
      left.matrix.multiplyMatrices(inner[0].home, leftAtRest);
      left.matrixWorldNeedsUpdate = true;
    },
    showOn: (display) => {
      lit = display === 'inner' ? inner : [outer];
      shape = shapes[display];
      sheet.mesh.visible = display === 'inner';
      outer.mesh.visible = display === 'outer';
    },
    get view() {
      return view;
    },
  };
};
