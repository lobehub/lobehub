import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';

// Sizes on the back are shares of a 71.9 mm wide iPhone, which is 438 points across.
const UNIT = 438;

interface Point {
  x: number;
  y: number;
}

export interface CameraLayout {
  bump?: Point & { height: number; radius: number; width: number };
  flash?: Point;
  lenses: Point[];
  lensRadius: number;
  scanner?: Point;
}

export interface DeviceForm {
  /** Radius of the edge between the side and the back. */
  backEdge: number;
  /** Aluminum around an inset glass panel, instead of glass up to the frame. */
  backPanel?: { bottom: number; radius: number; side: number; top: number };
  glassBack: boolean;
  thickness: number;
}

const u = (share: number) => share * UNIT;
const point = (x: number, y: number): Point => ({ x: u(x), y: u(y) });

const single = (): CameraLayout => ({
  flash: point(0.3, 0.155),
  lensRadius: u(0.082),
  lenses: [point(0.155, 0.155)],
});

const tablet = (): CameraLayout => ({ lensRadius: u(0.08), lenses: [point(0.16, 0.16)] });

const pill = (): CameraLayout => ({
  bump: { ...point(0.055, 0.055), height: u(0.49), radius: u(0.13), width: u(0.26) },
  flash: point(0.385, 0.185),
  lensRadius: u(0.105),
  lenses: [point(0.185, 0.185), point(0.185, 0.415)],
});

const square = (diagonal: boolean): CameraLayout => ({
  bump: { ...point(0.05, 0.05), height: u(0.42), radius: u(0.115), width: u(0.42) },
  flash: diagonal ? point(0.37, 0.15) : point(0.375, 0.26),
  lensRadius: u(0.092),
  lenses: diagonal
    ? [point(0.16, 0.16), point(0.36, 0.36)]
    : [point(0.165, 0.16), point(0.165, 0.36)],
});

const triple = (): CameraLayout => ({
  bump: { ...point(0.045, 0.045), height: u(0.52), radius: u(0.14), width: u(0.52) },
  flash: point(0.455, 0.135),
  lensRadius: u(0.108),
  lenses: [point(0.175, 0.18), point(0.175, 0.43), point(0.4, 0.305)],
  scanner: point(0.455, 0.475),
});

const triplePlateau = (width: number): CameraLayout => ({
  bump: {
    ...point(0.075, 0.06),
    height: u(0.545),
    radius: u(0.13),
    width: width - u(0.15),
  },
  flash: { x: width - u(0.189), y: u(0.195) },
  lensRadius: u(0.107),
  lenses: [point(0.204, 0.198), point(0.204, 0.468), point(0.456, 0.333)],
  scanner: { x: width - u(0.189), y: u(0.473) },
});

const singlePlateau = (width: number): CameraLayout => ({
  bump: { ...point(0.06, 0.05), height: u(0.27), radius: u(0.135), width: width - u(0.12) },
  flash: { x: width - u(0.19), y: u(0.185) },
  lensRadius: u(0.105),
  lenses: [point(0.195, 0.185)],
});

const foldable = (): CameraLayout => ({
  bump: { height: 130, radius: 65, width: 340, x: 34, y: 22 },
  flash: { x: 308, y: 87 },
  lensRadius: 47,
  lenses: [
    { x: 101, y: 87 },
    { x: 205, y: 87 },
  ],
});

const generation = (model: string) => Number(/^iPhone (\d+)/.exec(model)?.[1] ?? Infinity);
const isTablet = (model: string) => model.startsWith('iPad');
const isAir = (model: string) => model.startsWith('iPhone Air');
const isFoldable = (model: string) => model.startsWith('iPhone Duo');
const isPro = (model: string) => /^iPhone \d+ Pro/.test(model);
const isUnibody = (model: string) => isPro(model) && generation(model) >= 17;
const hasHomeButton = (model: string) => /^iPod|^iPhone (?:SE|[678]\b)/.test(model);
const hasSingleCamera = (model: string) =>
  hasHomeButton(model) || /^iPhone (?:X[Rʀ]|\d+e\b)/.test(model);

/** Which cameras to put on the back of `model`, recognizable rather than exact. */
export const cameraLayout = ({ model, width }: Pick<DeviceBody, 'model' | 'width'>) => {
  if (isTablet(model)) return tablet();
  if (isAir(model)) return singlePlateau(width);
  if (isFoldable(model)) return foldable();
  if (hasSingleCamera(model)) return single();
  if (isPro(model)) return isUnibody(model) ? triplePlateau(width) : triple();
  const number = generation(model);
  if (number >= 11 && number <= 15) return square(number >= 13);
  return pill();
};

export const deviceForm = ({ model }: Pick<DeviceBody, 'model'>): DeviceForm => {
  if (isTablet(model)) return { backEdge: 7, glassBack: false, thickness: 30 };
  if (isAir(model)) return { backEdge: 7, glassBack: true, thickness: 33 };
  // One half of it, less the gap the closed halves keep.
  if (isFoldable(model)) return { backEdge: 7, glassBack: true, thickness: 29 };
  if (isUnibody(model)) {
    return {
      backEdge: 16,
      backPanel: { bottom: u(0.045), radius: u(0.11), side: u(0.056), top: u(0.68) },
      glassBack: true,
      thickness: 53,
    };
  }
  if (hasHomeButton(model) || generation(model) === 11)
    return { backEdge: 20, glassBack: true, thickness: 45 };
  return { backEdge: 6, glassBack: true, thickness: 48 };
};
