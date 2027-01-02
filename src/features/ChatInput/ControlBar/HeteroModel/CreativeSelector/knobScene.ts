import {
  ACESFilmicToneMapping,
  AmbientLight,
  BoxGeometry,
  CylinderGeometry,
  DirectionalLight,
  Group,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/** A metal knob the dial turns; it springs to each new angle with a small overshoot. */
export interface KnobScene {
  dispose: () => void;
  /** Colour of the pointer line on the cap. */
  setAccent: (color: number) => void;
  /** Dial angle in degrees: 0 up, clockwise. */
  setAngle: (deg: number) => void;
}

/** Ridges around the skirt, and vertices per ridge. */
const RIDGES = 36;
const SEGMENTS = RIDGES * 6;

export const createKnobScene = (
  canvas: HTMLCanvasElement,
  { angle, dark, size }: { angle: number; dark: boolean; size: number },
): KnobScene => {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, canvas });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(size, size, false);
  renderer.toneMapping = ACESFilmicToneMapping;

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = environment;
  // Almost top-down, tilted just enough to show the knurled side.
  const camera = new PerspectiveCamera(26, 1, 0.1, 50);
  camera.position.set(0, 6.2, 1.9);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);

  const body = new Group();
  scene.add(body);

  const skirt = new CylinderGeometry(1, 1.05, 0.62, SEGMENTS, 1);
  const positions = skirt.attributes.position;
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const z = positions.getZ(i);
    if (Math.hypot(x, z) < 0.9) continue;
    const ridge = Math.sin(Math.atan2(z, x) * RIDGES) > 0 ? 1.03 : 1;
    positions.setX(i, x * ridge);
    positions.setZ(i, z * ridge);
  }
  skirt.computeVertexNormals();
  const metal = new MeshStandardMaterial({
    color: dark ? 0x3a3a40 : 0xd9d9de,
    metalness: 0.85,
    roughness: 0.32,
  });
  body.add(new Mesh(skirt, metal));

  const capGeometry = new CylinderGeometry(0.84, 0.84, 0.05, 96);
  const capMaterial = new MeshStandardMaterial({
    color: dark ? 0x55555c : 0xf2f2f5,
    metalness: 0.95,
    roughness: 0.18,
  });
  const cap = new Mesh(capGeometry, capMaterial);
  cap.position.y = 0.335;
  body.add(cap);

  const markGeometry = new BoxGeometry(0.1, 0.04, 0.46);
  const markMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0x9a9aa0,
    emissiveIntensity: 1.2,
    roughness: 0.4,
  });
  const mark = new Mesh(markGeometry, markMaterial);
  // Points at screen-up when the body is not rotated.
  mark.position.set(0, 0.37, -0.52);
  body.add(mark);

  const light = new DirectionalLight(0xffffff, 1.6);
  light.position.set(-3, 6, -2);
  scene.add(light, new AmbientLight(0xffffff, dark ? 0.25 : 0.5));

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const toRad = Math.PI / 180;
  let current = angle * toRad;
  let target = current;
  let velocity = 0;
  let last = performance.now();
  let frame = 0;

  const draw = (time: number) => {
    const dt = Math.min((time - last) / 1000, 0.05);
    last = time;
    if (reduce) current = target;
    else {
      // Under-damped spring: the small overshoot reads as a detent.
      velocity += ((target - current) * 260 - velocity * 20) * dt;
      current += velocity * dt;
    }
    // Rotating about +Y turns counter-clockwise seen from above, so negate for the dial's clockwise.
    body.rotation.y = -current;
    renderer.render(scene, camera);
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);

  return {
    dispose: () => {
      cancelAnimationFrame(frame);
      for (const disposable of [
        skirt,
        capGeometry,
        markGeometry,
        metal,
        capMaterial,
        markMaterial,
        environment,
        pmrem,
        renderer,
      ])
        disposable.dispose();
    },
    setAccent: (color) => {
      markMaterial.emissive.setHex(color);
    },
    setAngle: (deg) => {
      target = deg * toRad;
    },
  };
};
