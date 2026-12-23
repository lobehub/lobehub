import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';

const PROBE_SAMPLES = 20;
const PROBE_INTERVAL_MS = 1500;
const PROBE_POINT = { x: 0.5, y: 0.75 };
/** Sum of RGB differences at the centre pixel that counts as the picture having changed. */
const CHANGE_THRESHOLD = 60;

/**
 * Development measurement (`?probe=1`): taps the Simulator repeatedly and times each tap to the
 * first decoded frame whose centre pixel changed, then reports the samples to the host.
 */
export class TapProbe {
  private readonly sampler = new OffscreenCanvas(1, 1).getContext('2d', {
    willReadFrequently: true,
  })!;
  private readonly samples: number[] = [];
  private tappedAt?: number;
  private baseline?: Uint8ClampedArray;
  private lastSample?: Uint8ClampedArray;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly sendInput: (input: ViewerInput) => void,
    private readonly report: (samples: number[]) => void,
  ) {
    this.timer = setInterval(() => this.tap(), PROBE_INTERVAL_MS);
  }

  get summary() {
    if (this.samples.length === 0) return '';
    const sorted = [...this.samples].sort((a, b) => a - b);
    return `tap→picture n=${sorted.length} p50 ${sorted[Math.floor(sorted.length / 2)].toFixed(0)}ms`;
  }

  onFrame(frame: VideoFrame) {
    this.sampler.drawImage(
      frame,
      frame.displayWidth / 2,
      frame.displayHeight / 2,
      1,
      1,
      0,
      0,
      1,
      1,
    );
    const sample = this.sampler.getImageData(0, 0, 1, 1).data;
    this.lastSample = sample;
    if (this.tappedAt === undefined || !this.baseline) return;
    const diff =
      Math.abs(sample[0] - this.baseline[0]) +
      Math.abs(sample[1] - this.baseline[1]) +
      Math.abs(sample[2] - this.baseline[2]);
    if (diff < CHANGE_THRESHOLD) return;
    this.samples.push(performance.now() - this.tappedAt);
    this.tappedAt = undefined;
    if (this.samples.length === PROBE_SAMPLES) this.report(this.samples);
  }

  close() {
    clearInterval(this.timer);
  }

  private tap() {
    if (this.samples.length >= PROBE_SAMPLES || !this.lastSample) return;
    this.baseline = this.lastSample;
    this.tappedAt = performance.now();
    this.sendInput({ phase: 'down', points: [PROBE_POINT], t: 'touch' });
    this.sendInput({ phase: 'up', points: [PROBE_POINT], t: 'touch' });
  }
}
