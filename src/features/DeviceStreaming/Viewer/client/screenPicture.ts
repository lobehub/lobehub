import {
  type Group,
  Matrix4,
  MeshBasicMaterial,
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
  vec4 sampledDiffuseColor = texture2D(map, vMapUv, ${MIP_BIAS});
  vec2 fromCentre = (vMapUv - 0.5) * pictureSize;
  float radius = fromCentre.y > 0.0
    ? (fromCentre.x > 0.0 ? cornerRadii.x : cornerRadii.y)
    : (fromCentre.x > 0.0 ? cornerRadii.w : cornerRadii.z);
  vec2 corner = abs(fromCentre) - pictureSize * 0.5 + radius;
  float outside = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - radius;
  diffuseColor *= sampledDiffuseColor;
  diffuseColor.a *= clamp(0.5 - outside / fwidth(outside), 0.0, 1.0);
`;

/** The streamed picture, with corners that can grow from square to the display's own. */
export const createPictureMaterial = (map: Texture) => {
  const uniforms = {
    cornerRadii: { value: new Vector4() },
    pictureSize: { value: new Vector2(1, 1) },
  };
  const material = new MeshBasicMaterial({ map, toneMapped: false, transparent: true });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        () => 'uniform vec4 cornerRadii;\nuniform vec2 pictureSize;\nvoid main() {',
      )
      .replace('#include <map_fragment>', () => ROUND_CORNERS);
  };
  const shape = ({ height, radius, width }: PictureShape, roundness: number) => {
    uniforms.pictureSize.value.set(width, height);
    uniforms.cornerRadii.value.set(...radius).multiplyScalar(roundness);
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
