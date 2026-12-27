import { type PerspectiveCamera, Vector3 } from 'three';

import type { DeviceModel } from './deviceParts';
import type { FoldableModel } from './foldableMesh';
import { displayYaw } from './foldPose';
import { hiddenDepth, MAX_TURN, revealPose } from './frameTransition';
import { placePicture } from './screenPicture';

export const FIELD_OF_VIEW = 20;
const SLOPE = Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
const FIT_MARGIN = 1.07;
/** How far behind its place a 910 point tall body starts at least, to be seen coming. */
const APPROACH = 160 / 910;
/** A display held at an angle turns less on its way, to stay readable. */
const MAX_AWAY = Math.PI / 3;

export interface Arrangement {
  camera: PerspectiveCamera;
  device: DeviceModel;
  /** How a foldable is held once the picture is in it, `unfolded` when its inner display is lit. */
  fold?: { angle: number; model: FoldableModel; towardOuter: number; unfolded: boolean };
  /** Kept free under the device, in px; the flat picture has all of the canvas. */
  insetBottom: number;
  /** 0 is the flat picture, 1 the device facing front. */
  progress: number;
  size: { height: number; width: number };
  turned: { pitch: number; yaw: number };
}

/** The middle of what is seen of the lit display, sideways; for a group at the origin. */
const displayMiddle = ({ group, lit }: DeviceModel) => {
  group.updateMatrixWorld(true);
  const xs = lit.flatMap(({ home, mesh, width }) =>
    [-1, 1].map(
      (side) =>
        new Vector3((side * width) / 2, 0, 0)
          .applyMatrix4(home)
          .applyMatrix4(mesh.parent!.matrixWorld).x,
    ),
  );
  return (Math.min(...xs) + Math.max(...xs)) / 2;
};

/**
 * Fits the device in view and holds the picture where it is between that and flat. A foldable comes
 * with the lit display flat and folds on its way: one already folded would cut through the picture.
 */
export const arrangeDevice = (arrangement: Arrangement) => {
  const { camera, device, fold, insetBottom, progress, size, turned } = arrangement;
  const { roundness, seat, turn: fullTurn } = revealPose(progress);
  let turn = fullTurn;
  if (fold) {
    const { angle, model, towardOuter, unfolded } = fold;
    const flat = unfolded ? 180 : 0;
    model.pose(flat + (angle - flat) * seat, towardOuter);
    const away = Math.abs(displayYaw(angle, towardOuter, unfolded ? 'inner' : 'outer'));
    turn *= Math.min(1, Math.max(0, (MAX_AWAY - away) / MAX_TURN));
  }

  const { group, lit, picture, view } = device;
  const aspect = size.width / size.height;
  const room = 1 - insetBottom / size.height;
  const bodyAway = (Math.max(view.height / room, view.width / aspect) / 2 / SLOPE) * FIT_MARGIN;
  const pictureAway = Math.max(picture.height, picture.width / aspect) / 2 / SLOPE;
  const behind = Math.max(
    APPROACH * view.height,
    hiddenDepth({ body: view, bodyAway, picture, pictureAway }),
  );

  camera.aspect = aspect;
  camera.position.z = bodyAway + view.front;
  // Shifts the image, unlike moving the device, which would show it from above.
  const shift = (insetBottom / 2) * seat;
  camera.setViewOffset(size.width, size.height, 0, shift, size.width, size.height);

  // The turn is about the middle of the device, which may be far behind the display.
  group.position.set(0, 0, 0);
  group.rotation.set(turned.pitch, turned.yaw, 0);
  const middle = displayMiddle(device);
  group.rotation.y += turn;
  group.position.set(middle - displayMiddle(device), 0, -behind * (1 - seat));
  group.updateMatrixWorld(true);
  placePicture(lit, {
    flatZ: camera.position.z - pictureAway,
    group,
    seat,
    width: picture.width,
  });
  device.pictureMoved?.();
  return { roundness };
};
