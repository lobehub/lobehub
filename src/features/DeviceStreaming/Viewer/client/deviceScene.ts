import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import {
  AmbientLight,
  CanvasTexture,
  DirectionalLight,
  LinearFilter,
  LinearMipmapLinearFilter,
  NeutralToneMapping,
  PerspectiveCamera,
  PMREMGenerator,
  PointLight,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

import { buildDevice } from './deviceMesh';
import type { PointLocator } from './pointerInput';

const FIELD_OF_VIEW = 20;
const FIT_MARGIN = 1.07;
const RADIANS_PER_PX = 0.01;
const MAX_PITCH = Math.PI / 2.4;
const FRICTION = 0.996;
const MIN_SPEED = 0.000_05;
const THROW_WINDOW_MS = 60;
const RETURN_MS = 420;
const FACING_EPSILON = 0.03;

const nearestTurn = (yaw: number) => Math.round(yaw / (Math.PI * 2)) * Math.PI * 2;

export class DeviceScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 100, 20_000);
  private readonly raycaster = new Raycaster();
  private readonly texture: CanvasTexture;
  private readonly device: ReturnType<typeof buildDevice>;
  private readonly environment;
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  private frame?: number;
  private lastTick = 0;
  private velocity = { pitch: 0, yaw: 0 };
  private returning?: { from: { pitch: number; yaw: number }; startedAt: number; yaw: number };
  private drag?: { at: number; pointer: number; x: number; y: number };
  private facingFront = true;
  private lastPoint = { x: 0.5, y: 0.5 };
  private textureSize = '';

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly picture: HTMLCanvasElement,
    private readonly body: DeviceBody,
    private readonly onFacingFront: (facing: boolean) => void,
  ) {
    this.renderer = new WebGLRenderer({ alpha: true, antialias: true, canvas });
    this.renderer.setPixelRatio(devicePixelRatio);
    this.renderer.toneMapping = NeutralToneMapping;

    const generator = new PMREMGenerator(this.renderer);
    this.environment = generator.fromScene(new RoomEnvironment(), 0.04);
    generator.dispose();
    this.scene.environment = this.environment.texture;
    const key = new DirectionalLight(0xff_ff_ff, 1.6);
    key.position.set(-600, 900, 1400);
    const sheen = new PointLight(0xff_ff_ff, 1.4, 0, 0);
    sheen.position.set(-260, 420, 700);
    this.scene.add(new AmbientLight(0xff_ff_ff, 0.35), key, sheen);

    this.texture = new CanvasTexture(picture);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.device = buildDevice(body, this.texture);
    this.device.group.rotation.order = 'XYZ';
    this.scene.add(this.device.group);

    canvas.addEventListener('webglcontextrestored', this.onPicture);
    picture.addEventListener('pointerdown', this.onPointerDown);
    picture.addEventListener('pointermove', this.onPointerMove);
    picture.addEventListener('pointerup', this.onPointerEnd);
    picture.addEventListener('pointercancel', this.onPointerEnd);
    picture.addEventListener('dblclick', this.onDoubleClick);
    this.onPicture();
  }

  dispose() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.picture.removeEventListener('pointerdown', this.onPointerDown);
    this.picture.removeEventListener('pointermove', this.onPointerMove);
    this.picture.removeEventListener('pointerup', this.onPointerEnd);
    this.picture.removeEventListener('pointercancel', this.onPointerEnd);
    this.picture.removeEventListener('dblclick', this.onDoubleClick);
    this.picture.style.cursor = '';
    this.canvas.removeEventListener('webglcontextrestored', this.onPicture);
    this.device.dispose();
    this.texture.dispose();
    this.environment.dispose();
    this.renderer.dispose();
    // The browser keeps a limited number of contexts and drops the oldest, not the unused.
    this.renderer.forceContextLoss();
  }

  resize(width: number, height: number) {
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    const slope = Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    const fitHeight = this.body.height / 2 / slope;
    const fitWidth = this.body.width / 2 / slope / this.camera.aspect;
    this.camera.position.z = Math.max(fitHeight, fitWidth) * FIT_MARGIN + this.device.screenZ;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  onPicture = () => {
    if (!this.picture.width) return;
    const size = `${this.picture.width}x${this.picture.height}`;
    // WebGL texture storage keeps the size it was first given.
    if (size !== this.textureSize) this.texture.dispose();
    this.textureSize = size;
    this.texture.needsUpdate = true;
    this.invalidate();
  };

  faceFront() {
    const { x: pitch, y: yaw } = this.device.group.rotation;
    this.velocity = { pitch: 0, yaw: 0 };
    this.returning = {
      from: { pitch, yaw },
      startedAt: this.reducedMotion ? -Infinity : performance.now(),
      yaw: nearestTurn(yaw),
    };
    this.invalidate();
  }

  locate: PointLocator = (event, clamp) => {
    const box = this.canvas.getBoundingClientRect();
    const { group, screenZ } = this.device;
    group.updateMatrixWorld();
    this.raycaster.setFromCamera(
      new Vector2(
        ((event.clientX - box.x) / box.width) * 2 - 1,
        1 - ((event.clientY - box.y) / box.height) * 2,
      ),
      this.camera,
    );
    const ray = this.raycaster.ray.applyMatrix4(group.matrixWorld.clone().invert());
    // A finger still down has to be lifted somewhere, also once its ray misses the screen.
    const missed = clamp ? this.lastPoint : undefined;
    if (ray.direction.z >= 0) return missed;
    const distance = (screenZ - ray.origin.z) / ray.direction.z;
    const { screen, height, width } = this.body;
    const x = (ray.origin.x + ray.direction.x * distance + width / 2 - screen.x) / screen.width;
    const y = (height / 2 - ray.origin.y - ray.direction.y * distance - screen.y) / screen.height;
    const inside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    if (!inside && !clamp) return undefined;
    this.lastPoint = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    return this.lastPoint;
  };

  private onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || this.drag || this.locate(event, false)) return;
    this.picture.focus();
    this.picture.setPointerCapture(event.pointerId);
    this.picture.style.cursor = 'grabbing';
    this.returning = undefined;
    this.velocity = { pitch: 0, yaw: 0 };
    this.drag = {
      at: event.timeStamp,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
  };

  private onPointerMove = (event: PointerEvent) => {
    const { drag } = this;
    if (!drag) {
      if (event.buttons === 0) this.picture.style.cursor = this.locate(event, false) ? '' : 'grab';
      return;
    }
    if (event.pointerId !== drag.pointer) return;
    const yaw = (event.clientX - drag.x) * RADIANS_PER_PX;
    const pitch = (event.clientY - drag.y) * RADIANS_PER_PX;
    const elapsed = Math.max(1, event.timeStamp - drag.at);
    this.velocity = { pitch: pitch / elapsed, yaw: yaw / elapsed };
    this.drag = { ...drag, at: event.timeStamp, x: event.clientX, y: event.clientY };
    this.turn(yaw, pitch);
    this.invalidate();
  };

  private onPointerEnd = (event: PointerEvent) => {
    const { drag } = this;
    if (event.pointerId !== drag?.pointer) return;
    this.drag = undefined;
    this.picture.style.cursor = 'grab';
    if (this.reducedMotion || event.timeStamp - drag.at > THROW_WINDOW_MS)
      this.velocity = { pitch: 0, yaw: 0 };
    this.invalidate();
  };

  private onDoubleClick = (event: MouseEvent) => {
    if (!this.locate(event, false)) this.faceFront();
  };

  private turn(yaw: number, pitch: number) {
    const { rotation } = this.device.group;
    rotation.y += yaw;
    rotation.x = Math.min(MAX_PITCH, Math.max(-MAX_PITCH, rotation.x + pitch));
  }

  private invalidate() {
    if (this.frame !== undefined) return;
    this.lastTick = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = undefined;
    const elapsed = Math.max(0, now - this.lastTick);
    this.lastTick = now;
    const moving = this.advance(now, elapsed);
    this.renderer.render(this.scene, this.camera);
    this.reportFacing();
    if (moving) this.frame = requestAnimationFrame(this.tick);
  };

  private advance(now: number, elapsed: number) {
    const { rotation } = this.device.group;
    if (this.returning) {
      const { from, startedAt, yaw } = this.returning;
      const progress = Math.min(1, (now - startedAt) / RETURN_MS);
      const rest = (1 - progress) ** 3;
      rotation.x = from.pitch * rest;
      rotation.y = yaw + (from.yaw - yaw) * rest;
      if (progress === 1) this.returning = undefined;
      return progress < 1;
    }
    if (this.drag) return false;
    const { pitch, yaw } = this.velocity;
    if (Math.hypot(pitch, yaw) < MIN_SPEED) return false;
    this.turn(yaw * elapsed, pitch * elapsed);
    const kept = FRICTION ** elapsed;
    this.velocity = { pitch: pitch * kept, yaw: yaw * kept };
    return true;
  }

  private reportFacing() {
    const { x, y } = this.device.group.rotation;
    const facing = Math.hypot(x, y - nearestTurn(y)) < FACING_EPSILON;
    if (facing === this.facingFront) return;
    this.facingFront = facing;
    this.onFacingFront(facing);
  }
}
