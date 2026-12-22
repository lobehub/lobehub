import {
  BackSide,
  Color,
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
  { at: [-4, 5, 7], brightness: 3.2, size: [7, 5] },
  { at: [-8, 1, 1.5], brightness: 7, size: [1.6, 10] },
  { at: [8, 1, 2.5], brightness: 4.5, size: [1, 10] },
  { at: [0, 9, 0], brightness: 5, size: [9, 2] },
];

const backdrop = () => {
  const geometry = new SphereGeometry(14, 32, 32);
  const position = geometry.getAttribute('position');
  const colors: number[] = [];
  for (let index = 0; index < position.count; index++) {
    const level = 0.3 + 0.6 * ((position.getY(index) / 14 + 1) / 2) ** 1.6;
    colors.push(level, level, level * 1.03);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return new Mesh(geometry, new MeshBasicMaterial({ side: BackSide, vertexColors: true }));
};

/** What the metal and glass reflect: a dim room with softboxes, as in a product photo. */
export const createStudio = (renderer: WebGLRenderer) => {
  const scene = new Scene();
  scene.add(backdrop());
  for (const { at, brightness, size } of SOFTBOXES) {
    const box = new Mesh(
      new PlaneGeometry(...size),
      new MeshBasicMaterial({ color: new Color().setScalar(brightness), side: DoubleSide }),
    );
    box.position.set(...at);
    box.lookAt(0, 0, 0);
    scene.add(box);
  }
  const generator = new PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0.015);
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
  const light = new PointLight(0xff_ff_ff, 0.62 * reach, 0, 1);
  // Its reflection has to fall outside the black glass above a home button's screen.
  light.position.set(-0.12 * reach, (tallBezel ? 0.5 : 0.42) * reach, 0.3 * reach);
  return light;
};

export const createKeyLight = (reach: number) => {
  const light = new DirectionalLight(0xff_ff_ff, 0.9);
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
