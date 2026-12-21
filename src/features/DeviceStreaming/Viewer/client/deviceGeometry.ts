import { BufferGeometry, Float32BufferAttribute, Shape, ShapeGeometry } from 'three';

const CORNER_SEGMENTS = 32;
const ARC_SEGMENTS = 12;

export interface Size {
  height: number;
  radius: number;
  width: number;
}

export interface ProfilePoint {
  inset: number;
  /** Outward and forward parts of the surface normal. */
  normal: [out: number, forward: number];
  z: number;
}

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

export const roundedRect = ({ height, radius, width }: Size) => {
  const r = Math.max(0.01, Math.min(radius, width / 2, height / 2));
  const x = width / 2 - r;
  const y = height / 2 - r;
  return new Shape()
    .absarc(x, y, r, 0, Math.PI / 2, false)
    .absarc(-x, y, r, Math.PI / 2, Math.PI, false)
    .absarc(-x, -y, r, Math.PI, Math.PI * 1.5, false)
    .absarc(x, -y, r, Math.PI * 1.5, Math.PI * 2, false);
};

export const flatPanel = (size: Size) => new ShapeGeometry(roundedRect(size), CORNER_SEGMENTS);

/**
 * Sweeps `profile`, listed front to back, around a rounded rectangle. Unlike a beveled
 * ExtrudeGeometry its normals are exact, so metal shows no facets along the edges.
 */
export const loft = ({ height, radius, width }: Size, profile: ProfilePoint[]) => {
  const r = Math.min(radius, width / 2, height / 2);
  const contour = [0, 1, 2, 3].flatMap((quarter) => {
    const x = (quarter === 0 || quarter === 3 ? 1 : -1) * (width / 2 - r);
    const y = (quarter < 2 ? 1 : -1) * (height / 2 - r);
    return Array.from({ length: CORNER_SEGMENTS + 1 }, (_, index) => {
      const angle = ((quarter + index / CORNER_SEGMENTS) * Math.PI) / 2;
      return { cos: Math.cos(angle), sin: Math.sin(angle), x, y };
    });
  });

  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  for (const {
    inset,
    normal: [out, forward],
    z,
  } of profile) {
    for (const { cos, sin, x, y } of contour) {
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
    for (const { cos, sin, x, y } of contour) {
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
