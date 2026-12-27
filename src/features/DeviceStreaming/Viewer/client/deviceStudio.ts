import {
  AdditiveBlending,
  BackSide,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  Scene,
  SphereGeometry,
  type WebGLRenderer,
} from 'three';

const SOFTBOXES: Array<{
  at: [number, number, number];
  brightness: number;
  size: [number, number];
}> = [
  // Overhead, slightly to the front: the long highlight on every upper edge.
  { at: [0, 8, 2.5], brightness: 6, size: [16, 7] },
  // Two tall strips, uneven, so that the sides do not mirror each other.
  { at: [-8, 0.5, 2], brightness: 6.5, size: [4.5, 13] },
  { at: [8.5, 1, 0.5], brightness: 4.5, size: [3.4, 13] },
  // Wide and dim, for what faces the eye.
  { at: [-3.5, 4.5, 8], brightness: 1.2, size: [10, 7] },
  // Low, or the lower edges are lost against a dark page.
  { at: [0, -8, 3], brightness: 1.6, size: [16, 5] },
];

const backdrop = () => {
  const geometry = new SphereGeometry(14, 32, 32);
  const position = geometry.getAttribute('position');
  const colors: number[] = [];
  for (let index = 0; index < position.count; index++) {
    const level = 0.09 + 0.33 * ((position.getY(index) / 14 + 1) / 2) ** 2;
    colors.push(level, level, level * 1.03);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return new Mesh(geometry, new MeshBasicMaterial({ side: BackSide, vertexColors: true }));
};

const SOFT_EDGE = 0.35;
const falloff = (share: number) => {
  const x = Math.min(1, Math.min(share, 1 - share) / SOFT_EDGE);
  return x * x * (3 - 2 * x);
};

/** A light that fades toward its edges, or glass would mirror it as a cut-out. */
const softbox = (brightness: number, [width, height]: [number, number]) => {
  const geometry = new PlaneGeometry(width, height, 16, 16);
  const uv = geometry.getAttribute('uv');
  const colors: number[] = [];
  for (let index = 0; index < uv.count; index++) {
    const level = brightness * falloff(uv.getX(index)) * falloff(uv.getY(index));
    colors.push(level, level, level);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return new Mesh(
    geometry,
    new MeshBasicMaterial({ blending: AdditiveBlending, side: DoubleSide, vertexColors: true }),
  );
};

/** What the metal and glass reflect: a dark room with softboxes, as in a product photo. */
export const createStudio = (renderer: WebGLRenderer) => {
  const scene = new Scene();
  scene.add(backdrop());
  for (const { at, brightness, size } of SOFTBOXES) {
    const box = softbox(brightness, size);
    box.position.set(...at);
    box.lookAt(0, 0, 0);
    scene.add(box);
  }
  const generator = new PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0, 0.1, 100, { size: 512 });
  generator.dispose();
  scene.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.geometry.dispose();
    object.material.dispose();
  });
  return target;
};

/** Close to the device, so its light falls off along the flat back instead of tinting it evenly. */
export const createFillLight = (reach: number, tallBezel: boolean) => {
  const light = new PointLight(0xff_ff_ff, 0.3 * reach, 0, 1);
  // Its reflection has to fall outside the black glass above a home button's screen.
  light.position.set(-0.12 * reach, (tallBezel ? 0.5 : 0.42) * reach, 0.3 * reach);
  return light;
};

export const createKeyLight = (reach: number) => {
  const light = new DirectionalLight(0xff_ff_ff, 0.45);
  light.position.set(-0.55, 0.95, 1.5).multiplyScalar(reach);
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
  light.shadow.radius = 5;
  light.shadow.bias = -0.0004;
  light.shadow.normalBias = 1.5;
  Object.assign(light.shadow.camera, {
    bottom: -reach / 2,
    far: reach * 3,
    left: -reach / 2,
    near: reach * 0.5,
    right: reach / 2,
    top: reach / 2,
  });
  return light;
};
