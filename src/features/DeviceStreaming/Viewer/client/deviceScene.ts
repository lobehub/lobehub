import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import {
  CanvasTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NeutralToneMapping,
  PCFSoftShadowMap,
  PerspectiveCamera,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  WebGLRenderer,
} from 'three';

import { buildDevice } from './deviceMesh';
import type { DeviceModel, ScreenSurface } from './deviceParts';
import { createFillLight, createKeyLight, createStudio } from './deviceStudio';
import { buildFoldable, type FoldableBody, type FoldableModel } from './foldableMesh';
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
/** How far a foldable is opened before its outer display starts to face away. */
const AJAR = 35;
const FOLD_REST_MS = 450;
const TURN_EASING = 0.992;
const TURNED_EPSILON = 0.002;

const isFoldable = (body: DeviceBody): body is FoldableBody => !!body.fold;
const clampShare = (share: number) => Math.min(1, Math.max(0, share));
const nearestTurn = (yaw: number) => Math.round(yaw / (Math.PI * 2)) * Math.PI * 2;

export class DeviceScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 100, 20_000);
  private readonly raycaster = new Raycaster();
  private readonly texture: CanvasTexture;
  private readonly device: DeviceModel;
  private readonly foldable?: FoldableModel;
  private readonly environment;
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  private frame?: number;
  private lastTick = 0;
  private velocity = { pitch: 0, yaw: 0 };
  private returning?: { from: { pitch: number; yaw: number }; startedAt: number; yaw: number };
  private drag?: { at: number; pointer: number; x: number; y: number };
  private facingFront = true;
  private lastPoint = { x: 0.5, y: 0.5 };
  private lastSurface?: ScreenSurface;
  private aspect = 0;
  private opened = { angle: 0, at: -Infinity };
  private unfolded = false;
  private towardOuter = 0;
  private textureSize = '';

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly picture: HTMLCanvasElement,
    body: DeviceBody,
    private readonly onFacingFront: (facing: boolean) => void,
  ) {
    this.renderer = new WebGLRenderer({ alpha: true, antialias: true, canvas });
    this.renderer.setPixelRatio(devicePixelRatio);
    this.renderer.toneMapping = NeutralToneMapping;

    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.environment = createStudio(this.renderer);
    this.scene.environment = this.environment.texture;
    const reach = Math.hypot(body.fold?.width ?? body.width, body.height) * 1.1;
    this.scene.add(createKeyLight(reach), createFillLight(reach));

    this.texture = new CanvasTexture(picture);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.foldable = isFoldable(body) ? buildFoldable(body, this.texture) : undefined;
    this.device = this.foldable ?? buildDevice(body, this.texture);
    this.foldable?.pose(0, 0);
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
    this.aspect = width / height;
    this.fit();
    this.invalidate();
  }

  /** Opens a foldable by `angle` degrees. */
  fold(angle: number) {
    this.opened = { angle, at: performance.now() };
    this.invalidate();
  }

  private fit() {
    if (!this.aspect) return;
    const { front, height, width } = this.device.view;
    const slope = Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    const distance = Math.max(height, width / this.aspect) / 2 / slope;
    this.camera.aspect = this.aspect;
    this.camera.position.z = distance * FIT_MARGIN + front;
    this.camera.updateProjectionMatrix();
  }

  onPicture = () => {
    if (!this.picture.width) return;
    const size = `${this.picture.width}x${this.picture.height}`;
    // WebGL texture storage keeps the size it was first given.
    if (size !== this.textureSize) this.texture.dispose();
    this.textureSize = size;
    // A foldable's inner display is the one that is wider than tall.
    this.unfolded = this.picture.width > this.picture.height;
    this.foldable?.showOn(this.unfolded ? 'inner' : 'outer');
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
    this.device.group.updateMatrixWorld();
    this.raycaster.setFromCamera(
      new Vector2(
        ((event.clientX - box.x) / box.width) * 2 - 1,
        1 - ((event.clientY - box.y) / box.height) * 2,
      ),
      this.camera,
    );
    const { lit, occluders } = this.device;
    const hits = lit.flatMap((surface) => this.project(surface) ?? []);
    let hit = hits.find(({ inside }) => inside);
    if (hit && this.raycaster.intersectObjects(occluders, false)[0]?.distance < hit.distance)
      hit = undefined;
    // A finger still down has to be lifted somewhere, also once its ray misses the screen.
    if (!hit && clamp) {
      hit = hits.find(({ surface }) => surface === this.lastSurface);
      if (!hit) return this.lastPoint;
    }
    if (!hit) return undefined;
    const { surface, x, y } = hit;
    const [from, to] = surface.u;
    this.lastSurface = surface;
    this.lastPoint = { x: from + clampShare(x) * (to - from), y: clampShare(y) };
    return this.lastPoint;
  };

  /** Where the ray meets the plane of `surface`, unless that is seen from behind. */
  private project(surface: ScreenSurface) {
    const { height, mesh, width } = surface;
    const ray = this.raycaster.ray.clone().applyMatrix4(mesh.matrixWorld.clone().invert());
    const distance = -ray.origin.z / ray.direction.z;
    if (ray.direction.z >= 0 || distance <= 0) return undefined;
    const x = (ray.origin.x + ray.direction.x * distance) / width + 0.5;
    const y = 0.5 - (ray.origin.y + ray.direction.y * distance) / height;
    return { distance, inside: x >= 0 && x <= 1 && y >= 0 && y <= 1, surface, x, y };
  }

  private onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || this.drag || this.locate(event, false)) return;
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
    const folding = this.advanceFold(now, elapsed);
    const moving = this.advance(now, elapsed) || folding;
    this.renderer.render(this.scene, this.camera);
    this.reportFacing();
    if (moving) this.frame = requestAnimationFrame(this.tick);
  };

  /**
   * Opening turns the outer display away, but the Simulator keeps it lit until about half open.
   * Left there, the device turns round to show it.
   */
  private advanceFold(now: number, elapsed: number) {
    const { foldable, opened, towardOuter, unfolded } = this;
    if (!foldable) return false;
    const hidden = !unfolded && opened.angle > AJAR;
    const resting = now - opened.at > FOLD_REST_MS;
    const target = hidden && (resting || towardOuter > 0) ? 1 : 0;
    const rest = (towardOuter - target) * (this.reducedMotion ? 0 : TURN_EASING ** elapsed);
    const settled = Math.abs(rest) < TURNED_EPSILON;
    this.towardOuter = settled ? target : target + rest;
    foldable.pose(opened.angle, this.towardOuter);
    this.fit();
    return !settled || (hidden && !resting);
  }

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
