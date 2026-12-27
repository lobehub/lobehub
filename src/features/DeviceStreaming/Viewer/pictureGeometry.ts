import { contentRectIn, normalizeViewPoint } from '@lobechat/electron-client-ipc/streaming';

export interface StagePoint {
  x: number;
  y: number;
}

export interface StageBox {
  height: number;
  left: number;
  top: number;
  width: number;
}

/** Where things are on the streamed picture, for overlays drawn over it on the stage. */
export interface PictureGeometry {
  /** A part of the picture (0..1), in the stage's coordinates; undefined before the first frame. */
  box: (rect: { height: number; width: number; x: number; y: number }) => StageBox | undefined;
  /** Where a client point lies on the picture, 0..1; undefined off the picture. */
  locate: (client: StagePoint) => StagePoint | undefined;
  /** The stage's size; undefined before the first frame. */
  size: () => { height: number; width: number } | undefined;
  /** A client point in the stage's coordinates. */
  toStage: (client: StagePoint) => StagePoint | undefined;
}

/** Geometry of the picture a canvas shows scaled to fit, inside the canvas's parent (the stage). */
export const canvasPictureGeometry = (
  canvasOf: () => HTMLCanvasElement | null,
): PictureGeometry => {
  const shown = () => {
    const canvas = canvasOf();
    if (!canvas || canvas.width === 0 || !canvas.parentElement) return undefined;
    return {
      canvas,
      stage: canvas.parentElement.getBoundingClientRect(),
      view: canvas.getBoundingClientRect(),
    };
  };
  return {
    box: (rect) => {
      const at = shown();
      if (!at) return undefined;
      const box = contentRectIn(rect, at.view, at.canvas);
      return { ...box, left: box.left - at.stage.left, top: box.top - at.stage.top };
    },
    size: () => {
      const at = shown();
      return at && { height: at.stage.height, width: at.stage.width };
    },
    locate: (client) => {
      const at = shown();
      return at && normalizeViewPoint(client, at.view, at.canvas);
    },
    toStage: (client) => {
      const at = shown();
      return at && { x: client.x - at.stage.left, y: client.y - at.stage.top };
    },
  };
};
