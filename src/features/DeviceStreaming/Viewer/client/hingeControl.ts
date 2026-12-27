const CLOSED = 0;
const OPEN = 180;
const HALFWAY = 90;
const FOLD_MS = 520;
const SEND_INTERVAL_MS = 33;
// The Simulator switches displays somewhere between these.
const SURELY_CLOSED = 60;
const SURELY_OPEN = 90;
// Its display follows a command after a moment, which must not read as someone else folding it.
const COMMAND_SETTLES_MS = 1500;

/** How far the streamed foldable is opened, by the viewer or by whoever else folds it. */
export class HingeControl {
  private angle = CLOSED;
  private target = CLOSED;
  private unfolded?: boolean;
  private commandedAt = -Infinity;
  private sentAt = -Infinity;
  private pending?: ReturnType<typeof setTimeout>;
  private frame?: number;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly send: (angle: number) => void) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getAngle = () => this.angle;

  isOpen = () => this.target >= HALFWAY;

  set(angle: number) {
    this.stopFolding();
    this.command(angle);
    this.show(angle);
  }

  toggle() {
    this.command(this.isOpen() ? CLOSED : OPEN);
    this.foldTo(this.target);
  }

  /** The picture came from the inner display, or from the outer one. */
  showing(unfolded: boolean) {
    if (unfolded === this.unfolded) return;
    const first = this.unfolded === undefined;
    this.unfolded = unfolded;
    const rest = unfolded ? OPEN : CLOSED;
    if (first) {
      this.target = rest;
      this.show(rest);
      return;
    }
    if (performance.now() - this.commandedAt < COMMAND_SETTLES_MS) return;
    if (unfolded ? this.target > SURELY_CLOSED : this.target < SURELY_OPEN) return;
    this.target = rest;
    this.foldTo(rest);
  }

  /** Another device is streamed, folded in a way not known yet. */
  reset() {
    this.stopFolding();
    clearTimeout(this.pending);
    this.pending = undefined;
    this.unfolded = undefined;
    this.commandedAt = -Infinity;
  }

  private command(angle: number) {
    this.target = angle;
    this.commandedAt = performance.now();
    if (this.pending) return;
    const wait = Math.max(0, SEND_INTERVAL_MS - (this.commandedAt - this.sentAt));
    this.pending = setTimeout(() => {
      this.pending = undefined;
      this.sentAt = performance.now();
      this.send(this.target);
    }, wait);
  }

  private foldTo(angle: number) {
    this.stopFolding();
    const from = this.angle;
    const startedAt = performance.now();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.show(angle);
      return;
    }
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - startedAt) / FOLD_MS));
      const eased = progress * progress * (3 - 2 * progress);
      this.frame = progress < 1 ? requestAnimationFrame(step) : undefined;
      this.show(from + (angle - from) * eased);
    };
    this.frame = requestAnimationFrame(step);
  }

  private stopFolding() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private show(angle: number) {
    if (angle === this.angle) return;
    this.angle = angle;
    for (const listener of this.listeners) listener();
  }
}
