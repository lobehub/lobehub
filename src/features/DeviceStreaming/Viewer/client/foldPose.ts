export interface FoldSize {
  /** Of one half, from the display it folds around to its back. */
  depth: number;
  halfWidth: number;
  spine: number;
}

const HALF_OPEN = 90;

export const smooth = (share: number) => {
  const x = Math.min(1, Math.max(0, share));
  return x * x * (3 - 2 * x);
};

const heldAt = (angle: number, towardOuter: number) => {
  const opening = (angle * Math.PI) / 180;
  const fold = Math.PI - opening;
  const book = (-fold / 2) * smooth(angle / HALF_OPEN);
  return { fold, opening, yaw: book + (opening - book) * towardOuter };
};

/** How far the lit display, or the right half of the inner one, is turned from the eye. */
export const displayYaw = (angle: number, towardOuter: number, display: 'inner' | 'outer') => {
  const { opening, yaw } = heldAt(angle, towardOuter);
  return display === 'inner' ? yaw : yaw - opening;
};

/**
 * How to hold a foldable opened by `angle` degrees. Its right half faces +z around the origin's
 * y axis and the left one turns about it. It opens like a book; `towardOuter`, from 0 to 1, turns
 * the outer display on the left half's back to the eye instead.
 */
export const foldPose = (angle: number, towardOuter: number, size: FoldSize) => {
  const { depth, halfWidth, spine } = size;
  const { fold, yaw } = heldAt(angle, towardOuter);

  const turn = (x: number, z: number, by: number) => ({
    x: x * Math.cos(by) + z * Math.sin(by),
    z: z * Math.cos(by) - x * Math.sin(by),
  });
  const corners = [
    turn(0, 0, yaw),
    turn(halfWidth, 0, yaw),
    turn(halfWidth, -depth, yaw),
    turn(0, -depth, yaw),
    turn(-halfWidth, 0, fold + yaw),
    turn(-halfWidth, -depth, fold + yaw),
    turn(0, -depth, fold + yaw),
    turn(0, -spine, fold / 2 + yaw),
  ];
  const xs = corners.map(({ x }) => x);
  const zs = corners.map(({ z }) => z);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const far = Math.min(...zs);
  const near = Math.max(...zs);
  return {
    fold,
    front: (near - far) / 2,
    width: right - left,
    x: -(left + right) / 2,
    yaw,
    z: -(near + far) / 2,
  };
};
