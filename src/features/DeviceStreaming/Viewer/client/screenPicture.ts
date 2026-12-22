import {
  type Group,
  Matrix4,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  type Texture,
  Vector2,
  Vector3,
  Vector4,
} from 'three';

import type { CornerRadii, Size } from './deviceGeometry';
import type { ScreenSurface } from './deviceParts';

export type PictureShape = Omit<Size, 'radius'> & { radius: CornerRadii };

// Trilinear filtering blurs a slightly reduced picture; this keeps text as sharp as on a 2D canvas.
const MIP_BIAS = '-1.0';

const ROUND_CORNERS = `
  vec2 fromCentre = (vEmissiveMapUv - 0.5) * pictureSize;
  float radius = fromCentre.y > 0.0
    ? (fromCentre.x > 0.0 ? cornerRadii.x : cornerRadii.y)
    : (fromCentre.x > 0.0 ? cornerRadii.w : cornerRadii.z);
  vec2 corner = abs(fromCentre) - pictureSize * 0.5 + radius;
  float outside = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - radius;
  diffuseColor.a *= clamp(0.5 - outside / fwidth(outside), 0.0, 1.0);
`;

const PICTURE = `
  totalEmissiveRadiance = texture2D(emissiveMap, vEmissiveMapUv, ${MIP_BIAS}).rgb;
`;

// Only the softboxes are mirrored, not the lamps, which would be dots. Straight on, the glass is as
// clear as the picture without it.
const GLASS = `
  float away = 1.0 - abs(dot(normal, normalize(vViewPosition)));
  reflectedLight.directSpecular = vec3(0.0);
  reflectedLight.indirectSpecular *= glass * smoothstep(0.01, 0.12, away);
`;

const UNIFORMS = `
uniform vec4 cornerRadii;
uniform float glass;
uniform vec2 pictureSize;
void main() {
`;

/**
 * The streamed picture, glowing behind the glass of the display it is in: flat, it has neither the
 * display's corners nor any reflections.
 */
export const createPictureMaterial = (picture: Texture) => {
  const uniforms = {
    cornerRadii: { value: new Vector4() },
    glass: { value: 0 },
    pictureSize: { value: new Vector2(1, 1) },
  };
  const material = new MeshStandardMaterial({
    color: 0,
    // Soft reflections would show steps on a plain dark picture.
    dithering: true,
    emissive: 0xff_ff_ff,
    emissiveMap: picture,
    roughness: 0.05,
    toneMapped: false,
    transparent: true,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', () => UNIFORMS)
      .replace('#include <map_fragment>', () => ROUND_CORNERS)
      .replace('#include <emissivemap_fragment>', () => PICTURE)
      .replace('#include <lights_fragment_end>', (end) => end + GLASS);
  };
  const shape = (
    { height, radius, width }: PictureShape,
    { gloss, roundness }: { gloss: number; roundness: number },
  ) => {
    uniforms.pictureSize.value.set(width, height);
    uniforms.cornerRadii.value.set(...radius).multiplyScalar(roundness);
    uniforms.glass.value = gloss * roundness;
  };
  return { material, shape };
};

/** A plane showing the part of the picture between the shares `u` of its width. */
export const picturePlane = (width: number, height: number, u: ScreenSurface['u']) => {
  const geometry = new PlaneGeometry(width, height);
  const uv = geometry.getAttribute('uv');
  for (let index = 0; index < uv.count; index++)
    uv.setX(index, u[0] + uv.getX(index) * (u[1] - u[0]));
  return geometry;
};

const FACING_EYE = new Quaternion();
const UNSCALED = new Vector3(1, 1, 1);
const EDGE_ON = 0.05;

/**
 * Holds the picture between its flat place, facing the eye at depth `flatZ`, and its display in
 * `group`. The middle of the picture travels and each part turns around it, so a foldable's two
 * halves stay joined at the hinge. The picture follows its folds at once but the turn of the group
 * late, coming nearer where it would cut into the body. World matrices have to be current.
 */
export const placePicture = (
  surfaces: ScreenSurface[],
  options: { flatZ: number; group: Group; seat: number; width: number },
) => {
  const { flatZ, group, seat, width } = options;
  const late = FACING_EYE.clone()
    .slerp(group.quaternion, seat)
    .multiply(group.quaternion.clone().invert());

  const parts = surfaces.map((surface) => {
    const { height, home, mesh, u, width: partWidth } = surface;
    const parent = mesh.parent!.matrixWorld;
    const seated = new Matrix4().multiplyMatrices(parent, home);
    const middle = new Vector3((0.5 - (u[0] + u[1]) / 2) * width, 0, 0);
    const display = middle.clone().applyMatrix4(seated);
    const turned = new Quaternion().setFromRotationMatrix(seated).premultiply(late);
    const offset = middle.applyQuaternion(turned).negate();
    const corners = [-1, 1].flatMap((x) =>
      [-1, 1].map((y) =>
        new Vector3((x * partWidth) / 2, (y * height) / 2, 0).applyQuaternion(turned).add(offset),
      ),
    );
    return {
      corners,
      display,
      mesh,
      normal: new Vector3().setFromMatrixColumn(seated, 2),
      offset,
      parent,
      turned,
    };
  });

  // Every corner in front of its display: solved for the depth the way there starts from.
  const away = 1 - seat;
  let from = flatZ;
  if (away > 0) {
    for (const { corners, display, normal } of parts) {
      if (normal.z < EDGE_ON) continue;
      const aside = display.x * normal.x + display.y * normal.y;
      for (const corner of corners)
        from = Math.max(from, display.z + (aside - corner.dot(normal) / away) / normal.z);
    }
  }

  for (const { display, mesh, offset, parent, turned } of parts) {
    const at = new Vector3(0, 0, from).lerp(display, seat).add(offset);
    mesh.matrix.compose(at, turned, UNSCALED).premultiply(parent.clone().invert());
    mesh.matrixWorldNeedsUpdate = true;
  }
};
