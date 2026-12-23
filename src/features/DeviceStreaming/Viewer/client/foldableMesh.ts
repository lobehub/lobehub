import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import { Group, type Material } from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

import { type CornerRadii, edgeProfile, loft, raisedProfile } from './deviceGeometry';
import { deviceForm } from './deviceModel';
import {
  buildBottom,
  buildButtons,
  buildCameras,
  buildScreen,
  castShadows,
  createMaterials,
  type DeviceModel,
  disposeAll,
  evenCorners,
  LAYER,
  place,
  RIM,
} from './deviceParts';
import { foldPose, type FoldSize } from './foldPose';
import type { PictureShape } from './screenPicture';

export type FoldableBody = DeviceBody & { fold: NonNullable<DeviceBody['fold']> };

export interface FoldableModel extends DeviceModel {
  /** Opens it by `angle` degrees; see `foldPose` for `towardOuter`. */
  pose: (angle: number, towardOuter: number) => void;
  showOn: (display: 'inner' | 'outer') => void;
}

const SPINE = 12.5;
// Between the inner display and the plane the halves close on, so that closed ones do not touch.
const GAP = 2.5;
const INNER_EDGE = 3;
/** Room toward the eye, so that turning it does not push an edge out of view. */
const TURNING_ROOM = 0.35;
const HINGE_COVER = { depth: 2, width: 9 };

export const hingeLeft = (far: number, hinge: number): CornerRadii => [far, hinge, hinge, far];
const hingeRight = (far: number, hinge: number): CornerRadii => [hinge, far, far, hinge];

export interface HeldFoldable {
  fold: number;
  view: DeviceModel['view'];
}

/** Turns and centres `held` for a foldable of `size` opened by `angle` degrees. */
export const holdFoldable = (
  held: Group,
  angle: number,
  towardOuter: number,
  { height, ...size }: FoldSize & { height: number },
): HeldFoldable => {
  const pose = foldPose(angle, towardOuter, size);
  held.rotation.y = pose.yaw;
  held.position.set(pose.x, 0, pose.z);
  const front = Math.max(pose.front, size.halfWidth * TURNING_ROOM);
  return { fold: pose.fold, view: { front, height, width: pose.width } };
};

/**
 * A foldable in points: two halves around a hinge on the y axis, the right one with the cameras and
 * buttons, the left one with the outer display on its back. `group` is centred on what it shows.
 */
export const buildFoldable = (body: FoldableBody, picture: Material): FoldableModel => {
  const { buttons, fold, screen } = body;
  const { height } = fold;
  const { backEdge, thickness } = deviceForm(body);
  const halfWidth = fold.width / 2;
  const middle = halfWidth / 2;
  const depth = thickness + GAP;
  const cornerRadius = fold.screen.radius + fold.screen.y;

  const materials = createMaterials();
  materials.aluminum.color.set(0xcf_cb_c4);
  materials.aluminum.roughness = 0.2;
  materials.glass.color.set(0xe6_e5_e1);

  const group = new Group();
  const held = new Group();
  const right = new Group();
  const left = new Group();
  const spine = new Group();
  group.add(held);
  held.add(right, left, spine);

  const shell = (inward: 'left' | 'right') => {
    const corners = inward === 'left' ? hingeLeft : hingeRight;
    const side = inward === 'left' ? 1 : -1;
    const mesh = place(
      loft(
        { height, radius: corners(cornerRadius, fold.hingeRadius), width: halfWidth },
        edgeProfile(thickness, INNER_EDGE, backEdge),
      ),
      materials.aluminum,
      side * middle,
      0,
      -GAP - thickness / 2,
    );
    // Up to the hinge, where the display runs on into the other half.
    const face = { height: height - RIM * 2, width: halfWidth - RIM };
    const bezel = place(
      loft(
        { ...face, radius: corners(cornerRadius - RIM, 0.5) },
        raisedProfile(GAP - LAYER, 0.1, 0.4),
      ),
      materials.black,
      side * (face.width / 2),
      0,
      -GAP,
    );
    const width = fold.screen.width / 2;
    // On the hinge's axis, so that no gap opens between the two parts of the picture.
    const display = buildScreen(
      { height: fold.screen.height, width },
      inward === 'left' ? [0.5, 1] : [0, 0.5],
      picture,
      [side * (width / 2), 0, 0],
    );
    return { bezel, display, mesh };
  };
  const rightShell = shell('left');
  const leftShell = shell('right');
  right.add(rightShell.mesh, rightShell.bezel, rightShell.display.mesh);
  left.add(leftShell.mesh, leftShell.bezel, leftShell.display.mesh);

  const rightBack = new Group();
  rightBack.rotation.y = Math.PI;
  rightBack.position.set(halfWidth, 0, -depth);
  const glass = { height: height - backEdge * 2, width: halfWidth - backEdge * 2 };
  const cameras = buildCameras({ model: body.model, width: halfWidth }, false, materials);
  cameras.position.set(0, height / 2, 0.9);
  rightBack.add(
    place(
      loft(
        { ...glass, radius: hingeRight(cornerRadius - backEdge, 1) },
        raisedProfile(0.9, 0.1, 0.8),
      ),
      materials.glass,
      middle,
      0,
      0,
    ),
    cameras,
  );
  right.add(rightBack);

  const fittings = new Group();
  fittings.position.set(middle, 0, -GAP - thickness / 2);
  fittings.add(
    ...buildButtons(
      {
        buttons: buttons.map((button) =>
          button.side === 'top' ? { ...button, offset: button.offset - SPINE } : button,
        ),
        height,
        width: halfWidth,
      },
      thickness,
      materials.aluminum,
    ),
    ...buildBottom({ height }, materials.hole),
  );
  right.add(fittings);

  const leftBack = new Group();
  leftBack.rotation.y = Math.PI;
  leftBack.position.z = -depth;
  // The same border all around but at the hinge.
  const outer = buildScreen(screen, [0, 1], picture, [
    halfWidth - screen.y - screen.width / 2,
    0,
    1.6 + LAYER,
  ]);
  leftBack.add(
    place(
      loft(
        {
          height: height - RIM * 2,
          radius: hingeLeft(cornerRadius - RIM, 3),
          width: halfWidth - RIM * 2,
        },
        raisedProfile(1.6, 0.1, 1.4),
      ),
      materials.black,
      middle,
      0,
      0,
    ),
    outer.mesh,
  );
  left.add(leftBack);

  spine.add(
    place(
      new RoundedBoxGeometry(depth * 2 - 3, height - 8, SPINE - 3, 4, 3),
      materials.aluminum,
      0,
      0,
      -(SPINE + 3) / 2,
    ),
    place(
      new RoundedBoxGeometry(HINGE_COVER.width, height - RIM * 2, HINGE_COVER.depth, 2, 0.5),
      materials.black,
      0,
      0,
      -GAP - HINGE_COVER.depth / 2,
    ),
  );

  const inner = [leftShell.display, rightShell.display];
  castShadows(group, [...inner, outer]);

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
  let view = { front: depth, height, width: halfWidth };
  return {
    dispose: () => disposeAll(group, Object.values(materials)),
    group,
    get lit() {
      return lit;
    },
    occluders: [leftShell.mesh, rightShell.mesh],
    get picture() {
      return shape;
    },
    pose: (angle, towardOuter) => {
      const pose = holdFoldable(held, angle, towardOuter, {
        depth,
        halfWidth,
        height,
        spine: SPINE,
      });
      left.rotation.y = pose.fold;
      spine.rotation.y = pose.fold / 2;
      view = pose.view;
    },
    showOn: (display) => {
      lit = display === 'inner' ? inner : [outer];
      shape = shapes[display];
      // The display that is off is the black glass under it.
      for (const surface of [...inner, outer]) surface.mesh.visible = lit.includes(surface);
    },
    get view() {
      return view;
    },
  };
};
