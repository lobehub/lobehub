/**
 * Captures the main thread's JavaScript stack while the event loop is blocked, so a long stall
 * names the function that blocked it instead of only the requests and agent phases in flight.
 *
 * A worker thread watches a counter the main thread bumps every {@link BEAT_EVERY_MS}. When the
 * counter has not moved for `thresholdMs`, the worker connects to the main thread's inspector
 * (`inspector.Session#connectToMainThread`), pauses it, reads the call frames, resumes and
 * disconnects. The inspector reaches a busy main thread through a V8 interrupt, so this works
 * while the loop is stuck in JavaScript; inside one long native call the pause lands at the next
 * JavaScript frame. The stack is posted back and logged once the loop is free again.
 *
 * Cost: nothing on the main thread but the timer bump while no stall happens. A capture enables
 * the debugger on the main isolate for a moment (it re-announces every loaded script to the
 * session), which can stretch that stall by up to a few hundred milliseconds, so it runs at most
 * once per stall and once per `minIntervalMs` (10 minutes by default). It is off unless
 * `EVENT_LOOP_STALL_STACK_MS` is set.
 *
 * Frames carry function names and bundle file positions only.
 */
import { Worker } from 'node:worker_threads';

export const BEAT_EVERY_MS = 100;
export const DEFAULT_MIN_CAPTURE_INTERVAL_MS = 10 * 60_000;
export const DEFAULT_MAX_FRAMES = 20;

export interface StallStack {
  /** How long the counter had not moved when the main thread was paused. */
  blockedMs: number;
  /** Top frames, innermost first: `function file:line:column`. */
  frames: string[];
  /** Epoch ms at which the main thread last bumped the counter, i.e. when the stall began. */
  stalledSince: number;
}

export interface StallStackWatchdogOptions {
  maxFrames?: number;
  minIntervalMs?: number;
  /** Called on the main thread once the loop is free again. */
  onStack: (stack: StallStack) => void;
  thresholdMs: number;
  /** Reports a watchdog failure (it then stops). */
  warn: (message: string) => void;
}

/** Runs in the worker; plain CommonJS evaluated from a string, so it needs no bundled file. */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const inspector = require('node:inspector');

const counter = new Int32Array(workerData.buffer);
const { checkEveryMs, maxFrames, minIntervalMs, thresholdMs } = workerData;
let seen = Atomics.load(counter, 0);
let movedAt = Date.now();
let capturedThisStall = false;
let lastCaptureAt = -Infinity;
let busy = false;

const capture = async (blockedMs, stalledSince) => {
  const session = new inspector.Session();
  session.connectToMainThread();
  const post = (method, params) =>
    new Promise((resolve, reject) =>
      session.post(method, params || {}, (error, result) => (error ? reject(error) : resolve(result))),
    );
  // Paused frames can carry an empty url; enabling the debugger announces every script first.
  const urls = new Map();
  session.on('Debugger.scriptParsed', (m) => urls.set(m.params.scriptId, m.params.url));
  try {
    const paused = new Promise((resolve) => session.once('Debugger.paused', (m) => resolve(m.params)));
    await post('Debugger.enable');
    await post('Debugger.pause');
    const params = await Promise.race([
      paused,
      new Promise((resolve) => setTimeout(() => resolve(undefined), 5000)),
    ]);
    const frames = ((params && params.callFrames) || []).slice(0, maxFrames).map((frame) => {
      const name = frame.functionName || '(anonymous)';
      const { columnNumber, lineNumber, scriptId } = frame.location;
      const url = frame.url || urls.get(scriptId) || '?';
      return name + ' ' + url + ':' + (lineNumber + 1) + ':' + (columnNumber + 1);
    });
    await post('Debugger.resume').catch(() => {});
    parentPort.postMessage({ blockedMs, frames, stalledSince });
  } finally {
    await post('Debugger.disable').catch(() => {});
    session.disconnect();
  }
};

setInterval(() => {
  const value = Atomics.load(counter, 0);
  const now = Date.now();
  if (value !== seen) {
    seen = value;
    movedAt = now;
    capturedThisStall = false;
    return;
  }
  const blockedMs = now - movedAt;
  if (busy || capturedThisStall || blockedMs < thresholdMs || now - lastCaptureAt < minIntervalMs) return;
  busy = true;
  capturedThisStall = true;
  lastCaptureAt = now;
  capture(blockedMs, movedAt)
    .catch((error) => parentPort.postMessage({ error: String((error && error.message) || error) }))
    .finally(() => {
      busy = false;
    });
}, checkEveryMs);
`;

export const startStallStackWatchdog = ({
  maxFrames = DEFAULT_MAX_FRAMES,
  minIntervalMs = DEFAULT_MIN_CAPTURE_INTERVAL_MS,
  onStack,
  thresholdMs,
  warn,
}: StallStackWatchdogOptions) => {
  const counter = new Int32Array(new SharedArrayBuffer(4));
  const beat = setInterval(() => Atomics.add(counter, 0, 1), BEAT_EVERY_MS);
  beat.unref();

  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: {
      buffer: counter.buffer,
      checkEveryMs: Math.max(50, Math.min(500, Math.floor(thresholdMs / 4))),
      maxFrames,
      minIntervalMs,
      thresholdMs,
    },
  });
  worker.on('message', (message: Partial<StallStack> & { error?: string }) => {
    if (message.error) {
      warn(`[metrics] stall stack capture failed: ${message.error}`);
      return;
    }
    onStack({
      blockedMs: message.blockedMs ?? 0,
      frames: message.frames ?? [],
      stalledSince: message.stalledSince ?? Date.now(),
    });
  });
  worker.on('error', (error) => {
    clearInterval(beat);
    warn(`[metrics] stall stack watchdog stopped: ${error.message}`);
  });
  // After the listeners: adding the first `message` listener refs the worker's port again, which
  // would keep an otherwise idle process alive for an optional diagnostic.
  worker.unref();

  return {
    async stop() {
      clearInterval(beat);
      await worker.terminate();
    },
  };
};

export type StallStackWatchdog = ReturnType<typeof startStallStackWatchdog>;
