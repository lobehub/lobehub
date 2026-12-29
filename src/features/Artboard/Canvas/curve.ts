export type Point = [number, number];

const CORNER = 24;
const CHEVRON_SPREAD = 0.5;

const fmt = (value: number) => String(Math.round(value * 10) / 10);
const at = ([x, y]: Point) => `${fmt(x)} ${fmt(y)}`;

const unit = (a: Point, b: Point): Point => {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return length ? [(b[0] - a[0]) / length, (b[1] - a[1]) / length] : [0, 0];
};

/** The route itself, with its corners rounded. */
export const edgeCurve = (points: Point[]) => {
  let d = `M${at(points[0])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const corner = points[i];
    const next = points[i + 1];
    const radius = Math.min(
      CORNER,
      Math.hypot(corner[0] - prev[0], corner[1] - prev[1]) / 2,
      Math.hypot(next[0] - corner[0], next[1] - corner[1]) / 2,
    );
    const into = unit(prev, corner);
    const out = unit(corner, next);
    d += ` L${at([corner[0] - into[0] * radius, corner[1] - into[1] * radius])}`;
    d += ` Q${at(corner)} ${at([corner[0] + out[0] * radius, corner[1] + out[1] * radius])}`;
  }
  return `${d} L${at(points.at(-1)!)}`;
};

const headingOf = (points: Point[]) => {
  for (let i = points.length - 1; i > 0; i--) {
    const dx = points[i][0] - points[i - 1][0];
    const dy = points[i][1] - points[i - 1][1];
    if (dx || dy) return Math.atan2(dy, dx);
  }
  return 0;
};

export const edgeArrow = (points: Point[], size: number) => {
  const tip = points.at(-1)!;
  const heading = headingOf(points);
  const [a, b] = [-1, 1].map((side): Point => {
    const angle = heading + Math.PI + side * CHEVRON_SPREAD;
    return [tip[0] + Math.cos(angle) * size, tip[1] + Math.sin(angle) * size];
  });
  return `M${at(a)} L${at(tip)} L${at(b)}`;
};

const CHEVRON_PER_STROKE = 5;

export const arrowSize = (strokeWidth: number) => strokeWidth * CHEVRON_PER_STROKE;

export const strokeWidthOf = (k: number, strong: boolean) =>
  Math.max(1.5, 1 / k) * (strong ? 1.5 : 1);
