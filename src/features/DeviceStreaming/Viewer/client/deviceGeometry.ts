import { BufferGeometry, Float32BufferAttribute, Shape, ShapeGeometry } from 'three';

const CORNER_SEGMENTS = 32;
const ARC_SEGMENTS = 12;

/** Counterclockwise from the top right. */
export type CornerRadii = [number, number, number, number];

export interface Size {
  height: number;
  radius: CornerRadii | number;
  width: number;
}

export interface ProfilePoint {
  inset: number;
  /** Outward and forward parts of the surface normal. */
  normal: [out: number, forward: number];
  z: number;
}

const MIN_RADIUS = 0.01;

const cornersOf = ({ height, radius, width }: Size) =>
  (Array.isArray(radius) ? radius : [radius, radius, radius, radius]).map((wanted, quarter) => {
    const r = Math.max(MIN_RADIUS, Math.min(wanted, width / 2, height / 2));
    return {
      r,
      x: (quarter === 0 || quarter === 3 ? 1 : -1) * (width / 2 - r),
      y: (quarter < 2 ? 1 : -1) * (height / 2 - r),
    };
  });

const arc = (
  from: number,
  to: number,
  at: (cos: number, sin: number) => ProfilePoint,
): ProfilePoint[] =>
  Array.from({ length: ARC_SEGMENTS + 1 }, (_, index) => {
    const angle = from + ((to - from) * index) / ARC_SEGMENTS;
    return at(Math.cos(angle), Math.sin(angle));
  });

export const edgeProfile = (depth: number, front: number, back: number): ProfilePoint[] => [
  ...arc(Math.PI / 2, 0, (cos, sin) => ({
    inset: front * (1 - cos),
    normal: [cos, sin],
    z: depth / 2 - front * (1 - sin),
  })),
  ...arc(0, -Math.PI / 2, (cos, sin) => ({
    inset: back * (1 - cos),
    normal: [cos, sin],
    z: -depth / 2 + back * (1 + sin),
  })),
];

export const raisedProfile = (height: number, foot: number, edge: number): ProfilePoint[] => [
  ...arc(Math.PI / 2, 0, (cos, sin) => ({
    inset: edge * (1 - cos),
    normal: [cos, sin],
    z: height - edge * (1 - sin),
  })),
  ...arc(0, Math.PI / 2, (cos, sin) => ({
    inset: -foot * (1 - cos),
    normal: [cos, sin],
    z: foot * (1 - sin),
  })),
];

export const roundedRect = (size: Size) => {
  const shape = new Shape();
  for (const [quarter, { r, x, y }] of cornersOf(size).entries())
    shape.absarc(x, y, r, (quarter * Math.PI) / 2, ((quarter + 1) * Math.PI) / 2, false);
  return shape;
};

export const flatPanel = (size: Size) => new ShapeGeometry(roundedRect(size), CORNER_SEGMENTS);

/**
 * Sweeps `profile`, listed front to back, around a rounded rectangle. Unlike a beveled
 * ExtrudeGeometry its normals are exact, so metal shows no facets along the edges.
 */
export const loft = (size: Size, profile: ProfilePoint[]) => {
  const contour = cornersOf(size).flatMap(({ r, x, y }, quarter) =>
    Array.from({ length: CORNER_SEGMENTS + 1 }, (_, index) => {
      const angle = ((quarter + index / CORNER_SEGMENTS) * Math.PI) / 2;
      return { cos: Math.cos(angle), r, sin: Math.sin(angle), x, y };
    }),
  );

  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  for (const {
    inset,
    normal: [out, forward],
    z,
  } of profile) {
    for (const { cos, r, sin, x, y } of contour) {
      position.push(x + cos * (r - inset), y + sin * (r - inset), z);
      normal.push(cos * out, sin * out, forward);
    }
  }
  const count = contour.length;
  for (let ring = 0; ring < profile.length - 1; ring++) {
    for (let step = 0; step < count; step++) {
      const next = (step + 1) % count;
      const a = ring * count + step;
      const b = ring * count + next;
      index.push(a, a + count, b, b, a + count, b + count);
    }
  }
  for (const [ring, forward] of [
    [0, 1],
    [profile.length - 1, -1],
  ]) {
    const centre = position.length / 3;
    const { inset, z } = profile[ring];
    position.push(0, 0, z);
    normal.push(0, 0, forward);
    for (const { cos, r, sin, x, y } of contour) {
      position.push(x + cos * (r - inset), y + sin * (r - inset), z);
      normal.push(0, 0, forward);
    }
    for (let step = 0; step < count; step++) {
      const a = centre + 1 + step;
      const b = centre + 1 + ((step + 1) % count);
      if (forward > 0) index.push(centre, a, b);
      else index.push(centre, b, a);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  geometry.setIndex(index);
  return geometry;
};

/** A strip across the right-hand side of a loft, just proud of its surface. */
export const sideBand = (width: number, bandHeight: number, profile: ProfilePoint[]) => {
  const proud = 0.15;
  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  for (const {
    inset,
    normal: [out, forward],
    z,
  } of profile) {
    for (const y of [bandHeight / 2, -bandHeight / 2]) {
      position.push(width / 2 - inset + out * proud, y, z + forward * proud);
      normal.push(out, 0, forward);
    }
  }
  for (let ring = 0; ring < profile.length - 1; ring++) {
    const a = ring * 2;
    index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  geometry.setIndex(index);
  return geometry;
};
