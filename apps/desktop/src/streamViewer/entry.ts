// Stream viewer window: decodes access units from the stream host with WebCodecs (hardware, no
// buffering) and sends pointer, keyboard and button input back. `?probe=1` taps the Simulator
// repeatedly and measures the time from sending the tap to the first decoded frame that changed.
import {
  type HostToViewerMessage,
  STREAM_VIEWER_PORT_CHANNEL,
  type ViewerInput,
  type ViewerToHostMessage,
} from '../common/streaming/viewerPort';
import { normalizeViewPoint } from '../main/modules/streaming/input/coords';

const MAX_DECODE_QUEUE = 2;
const PROBE_SAMPLES = 20;
const PROBE_INTERVAL_MS = 1500;
const PROBE_POINT = { x: 0.5, y: 0.75 };

const canvas = document.querySelector<HTMLCanvasElement>('#screen')!;
const context = canvas.getContext('2d')!;
const statsView = document.querySelector<HTMLDivElement>('#stats')!;
const probeEnabled = new URLSearchParams(location.search).has('probe');

let port: MessagePort | undefined;
let decoder: VideoDecoder | undefined;
let configuredCodec: string | undefined;
let waitingForKeyframe = true;
let chunkTimestamp = 0;
const decodeStartedAt = new Map<number, number>();

const metrics = { decodeMs: 0, framesThisSecond: 0, fps: 0, hostToViewerMs: 0 };
let hostStats: Extract<HostToViewerMessage, { type: 'stats' }> | undefined;
let lastError = '';

const send = (message: ViewerToHostMessage) => port?.postMessage(message);
const sendInput = (input: ViewerInput) => send({ input, type: 'input' });

// ── Decoding ──────────────────────────────────────────────────────────────────────────────────

const requestKeyframe = () => {
  waitingForKeyframe = true;
  send({ type: 'keyframe' });
};

const configure = (codec: string) => {
  decoder?.close();
  decoder = new VideoDecoder({
    error: (error) => {
      lastError = `decoder: ${error.message}`;
      configuredCodec = undefined;
      requestKeyframe();
    },
    output: onFrame,
  });
  decoder.configure({ codec, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true });
  configuredCodec = codec;
  waitingForKeyframe = true;
};

const onAccessUnit = (unit: Extract<HostToViewerMessage, { type: 'access-unit' }>) => {
  metrics.hostToViewerMs = Date.now() - unit.receivedWallMs;
  if (unit.key && unit.codecString && unit.codecString !== configuredCodec)
    configure(unit.codecString);
  if (decoder?.state !== 'configured') {
    if (!unit.key) requestKeyframe();
    return;
  }
  if (waitingForKeyframe && !unit.key) return;
  // A decoder that falls behind would show a picture drifting into the past; skip to a keyframe.
  if (!unit.key && decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
    requestKeyframe();
    return;
  }
  waitingForKeyframe = false;
  chunkTimestamp++;
  decodeStartedAt.set(chunkTimestamp, performance.now());
  decoder.decode(
    new EncodedVideoChunk({
      data: unit.data,
      timestamp: chunkTimestamp,
      type: unit.key ? 'key' : 'delta',
    }),
  );
};

function onFrame(frame: VideoFrame) {
  const startedAt = decodeStartedAt.get(frame.timestamp);
  decodeStartedAt.delete(frame.timestamp);
  if (startedAt !== undefined) metrics.decodeMs = performance.now() - startedAt;
  if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
    canvas.width = frame.displayWidth;
    canvas.height = frame.displayHeight;
  }
  context.drawImage(frame, 0, 0);
  probe.onFrame(frame);
  frame.close();
  metrics.framesThisSecond++;
}

// ── Input ─────────────────────────────────────────────────────────────────────────────────────

const toPoint = (event: PointerEvent, clamp: boolean) =>
  canvas.width === 0
    ? undefined
    : normalizeViewPoint(
        { x: event.clientX, y: event.clientY },
        canvas.getBoundingClientRect(),
        canvas,
        { clamp },
      );

let activePointer: number | undefined;
let pendingMove: { x: number; y: number } | undefined;

canvas.addEventListener('pointerdown', (event) => {
  const point = toPoint(event, false);
  if (activePointer !== undefined || !point) return;
  activePointer = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  sendInput({ phase: 'down', points: [point], t: 'touch' });
});
canvas.addEventListener('pointermove', (event) => {
  if (event.pointerId !== activePointer) return;
  // Coalesce to one move per animation frame; the pointer channel drops stale ones anyway.
  if (!pendingMove) {
    requestAnimationFrame(() => {
      if (pendingMove && activePointer !== undefined)
        sendInput({ phase: 'move', points: [pendingMove], t: 'touch' });
      pendingMove = undefined;
    });
  }
  pendingMove = toPoint(event, true);
});
const endPointer = (event: PointerEvent) => {
  if (event.pointerId !== activePointer) return;
  activePointer = undefined;
  pendingMove = undefined;
  const point = toPoint(event, true);
  if (point) sendInput({ phase: 'up', points: [point], t: 'touch' });
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

for (const type of ['keydown', 'keyup'] as const) {
  window.addEventListener(type, (event) => {
    if (event.repeat) return;
    event.preventDefault();
    sendInput({ code: event.code, phase: type === 'keydown' ? 'down' : 'up', t: 'key' });
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-button]')) {
  const name = button.dataset.button as Extract<ViewerInput, { t: 'button' }>['name'];
  button.addEventListener('pointerdown', () => sendInput({ name, phase: 'down', t: 'button' }));
  button.addEventListener('pointerup', () => sendInput({ name, phase: 'up', t: 'button' }));
}

// ── Touch→picture probe ───────────────────────────────────────────────────────────────────────

const probe = (() => {
  const sampler = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
  const samples: number[] = [];
  let tappedAt: number | undefined;
  let baseline: Uint8ClampedArray | undefined;
  let lastSample: Uint8ClampedArray | undefined;

  const sample = (frame: VideoFrame) => {
    sampler.drawImage(frame, frame.displayWidth / 2, frame.displayHeight / 2, 1, 1, 0, 0, 1, 1);
    return sampler.getImageData(0, 0, 1, 1).data;
  };

  const tap = () => {
    if (samples.length >= PROBE_SAMPLES || !lastSample) return;
    baseline = lastSample;
    tappedAt = performance.now();
    sendInput({ phase: 'down', points: [PROBE_POINT], t: 'touch' });
    sendInput({ phase: 'up', points: [PROBE_POINT], t: 'touch' });
  };

  if (probeEnabled) setInterval(tap, PROBE_INTERVAL_MS);

  return {
    get summary() {
      if (samples.length === 0) return '';
      const sorted = [...samples].sort((a, b) => a - b);
      return `tap→picture n=${sorted.length} p50 ${sorted[Math.floor(sorted.length / 2)].toFixed(0)}ms`;
    },
    onFrame: (frame: VideoFrame) => {
      if (!probeEnabled) return;
      lastSample = sample(frame);
      if (tappedAt === undefined || !baseline) return;
      const diff =
        Math.abs(lastSample[0] - baseline[0]) +
        Math.abs(lastSample[1] - baseline[1]) +
        Math.abs(lastSample[2] - baseline[2]);
      if (diff < 60) return;
      samples.push(performance.now() - tappedAt);
      tappedAt = undefined;
      if (samples.length === PROBE_SAMPLES) send({ samples, type: 'probe-result' });
    },
  };
})();

// ── Wiring ────────────────────────────────────────────────────────────────────────────────────

window.addEventListener('message', (event) => {
  if (event.data !== STREAM_VIEWER_PORT_CHANNEL || !event.ports[0]) return;
  port = event.ports[0];
  port.onmessage = ({ data }: MessageEvent<HostToViewerMessage>) => {
    if (data.type === 'access-unit') onAccessUnit(data);
    else if (data.type === 'stats') hostStats = data;
    else lastError = data.message;
  };
  requestKeyframe();
});

setInterval(() => {
  // Until the first keyframe decodes, keep asking: the first request can race the connection.
  if (port && decoder?.state !== 'configured') requestKeyframe();
  metrics.fps = metrics.framesThisSecond;
  metrics.framesThisSecond = 0;
  const lines = [
    `${metrics.fps} fps · decode ${metrics.decodeMs.toFixed(1)}ms · host→view ${metrics.hostToViewerMs}ms`,
    hostStats
      ? `encode ${hostStats.encodeP50Ms.toFixed(1)}ms · net ${hostStats.rttMs.toFixed(1)}ms · ${(hostStats.bitrate / 1e6).toFixed(1)} Mbps`
      : 'waiting for host…',
    hostStats
      ? `captured ${hostStats.counters.captured} (dropped enc ${hostStats.counters.encoderDropped} / queue ${hostStats.counters.queueDropped}) · sent ${hostStats.counters.sent} · received ${hostStats.counters.received} · PLI ${hostStats.counters.keyframeRequests}`
      : '',
    probe.summary,
    lastError,
  ];
  statsView.textContent = lines.filter(Boolean).join('\n');
}, 1000);
