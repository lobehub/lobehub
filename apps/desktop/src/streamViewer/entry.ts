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
import { AudioPlayer } from './audioPlayer';
import { setUpClipboardButtons } from './clipboard';

const MAX_DECODE_QUEUE = 2;
const PROBE_SAMPLES = 20;
const PROBE_INTERVAL_MS = 1500;
const PROBE_POINT = { x: 0.5, y: 0.75 };
/** Main profile, level 5.1: covers a Simulator screen at 60 fps. */
const HEVC_PROBE_CODEC = 'hvc1.1.6.L153.B0';

const canvas = document.querySelector<HTMLCanvasElement>('#screen')!;
const context = canvas.getContext('2d')!;
const statsView = document.querySelector<HTMLDivElement>('#stats')!;
const sourcePicker = document.querySelector<HTMLSelectElement>('#source')!;
const soundButton = document.querySelector<HTMLButtonElement>('#sound')!;
const params = new URLSearchParams(location.search);
const probeEnabled = params.has('probe');
/** The Simulator to stream when the publisher lists it; otherwise its first booted one. */
const preferredUdid = params.get('udid') ?? undefined;
const viewerName = params.get('viewer') ?? 'LobeHub Desktop';
/** The picker value of the main display; every other value is a Simulator's udid. */
const DISPLAY_OPTION = 'display';
/** The selected picker value. */
let selected: string | undefined;
/** The picker value of what the publisher actually streams; input follows this, not the picker. */
let streaming: string | undefined;
const streamingDisplay = () => streaming === DISPLAY_OPTION;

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

// ── Sound ─────────────────────────────────────────────────────────────────────────────────────

const audioPlayer = new AudioPlayer((message) => (lastError = message));
/** Whether the publisher sends sound, as it last said. */
let soundOn = false;
let audioSummary = audioPlayer.tick();

const showSound = () => {
  soundButton.textContent = soundOn ? 'Sound on' : 'Sound off';
  soundButton.setAttribute('aria-pressed', String(soundOn));
};
soundButton.addEventListener('click', () => send({ enabled: !soundOn, type: 'audio' }));
showSound();

// ── Clipboard ─────────────────────────────────────────────────────────────────────────────────

let clipboardStatus = '';
const onClipboardResult = setUpClipboardButtons({
  fetchButton: document.querySelector<HTMLButtonElement>('#clipboard-fetch')!,
  send,
  sendButton: document.querySelector<HTMLButtonElement>('#clipboard-send')!,
  setStatus: (text) => (clipboardStatus = text),
});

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
  if (
    unit.key &&
    unit.codecString &&
    (unit.paramSetsChanged || unit.codecString !== configuredCodec)
  )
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

const toPoint = (event: MouseEvent, clamp: boolean) =>
  canvas.width === 0
    ? undefined
    : normalizeViewPoint(
        { x: event.clientX, y: event.clientY },
        canvas.getBoundingClientRect(),
        canvas,
        { clamp },
      );

// A Simulator gets touches (one finger); the main display gets a mouse with every button and hover.
const MOUSE_BUTTONS: Record<number, 'left' | 'middle' | 'right'> = {
  0: 'left',
  1: 'middle',
  2: 'right',
};
const WHEEL_LINE_PX = 16;

let activePointer: number | undefined;
let pendingMove: ViewerInput | undefined;

/** Coalesces moves to one per animation frame; the pointer channel drops stale ones anyway. */
const queueMove = (input: ViewerInput) => {
  if (!pendingMove) {
    requestAnimationFrame(() => {
      if (pendingMove) sendInput(pendingMove);
      pendingMove = undefined;
    });
  }
  pendingMove = input;
};

canvas.addEventListener('pointerdown', (event) => {
  const point = toPoint(event, false);
  if (!point) return;
  if (streamingDisplay()) {
    const button = MOUSE_BUTTONS[event.button];
    if (!button) return;
    canvas.setPointerCapture(event.pointerId);
    pendingMove = undefined;
    sendInput({ button, phase: 'down', t: 'mouse', ...point });
    return;
  }
  if (activePointer !== undefined) return;
  activePointer = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  sendInput({ phase: 'down', points: [point], t: 'touch' });
});
canvas.addEventListener('pointermove', (event) => {
  if (streamingDisplay()) {
    // While a button is held the drag may leave the picture and must end at its edge.
    const point = toPoint(event, event.buttons !== 0);
    if (point) queueMove({ t: 'mouse-move', ...point });
    return;
  }
  if (event.pointerId !== activePointer) return;
  const point = toPoint(event, true);
  if (point) queueMove({ phase: 'move', points: [point], t: 'touch' });
});
const endPointer = (event: PointerEvent) => {
  const point = toPoint(event, true);
  if (streamingDisplay()) {
    const button = MOUSE_BUTTONS[event.button];
    pendingMove = undefined;
    if (button && point) sendInput({ button, phase: 'up', t: 'mouse', ...point });
    return;
  }
  if (event.pointerId !== activePointer) return;
  activePointer = undefined;
  pendingMove = undefined;
  if (point) sendInput({ phase: 'up', points: [point], t: 'touch' });
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('contextmenu', (event) => event.preventDefault());
canvas.addEventListener(
  'wheel',
  (event) => {
    if (!streamingDisplay()) return;
    event.preventDefault();
    const point = toPoint(event, true);
    if (!point) return;
    const scale =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? WHEEL_LINE_PX
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? canvas.clientHeight
          : 1;
    sendInput({ dx: event.deltaX * scale, dy: event.deltaY * scale, t: 'wheel', ...point });
  },
  { passive: false },
);

for (const type of ['keydown', 'keyup'] as const) {
  window.addEventListener(type, (event) => {
    // The Simulator repeats a held key itself; macOS does not repeat injected keys, so the
    // viewer's own repeats are forwarded for the display.
    if (event.repeat && !streamingDisplay()) return;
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

const selectSource = (value: string) => {
  selected = value;
  sourcePicker.value = value;
  lastError = '';
  activePointer = undefined;
  pendingMove = undefined;
  send({
    source: value === DISPLAY_OPTION ? { kind: 'display' } : { kind: 'simulator', udid: value },
    type: 'select',
  });
};

sourcePicker.addEventListener('change', () => {
  if (sourcePicker.value && sourcePicker.value !== selected) selectSource(sourcePicker.value);
});

const onControl = (message: Extract<HostToViewerMessage, { type: 'control' }>['message']) => {
  switch (message.type) {
    case 'sources': {
      const display = new Option(
        message.display.available
          ? 'Desktop'
          : `Desktop (${message.display.reason ?? 'unavailable'})`,
        DISPLAY_OPTION,
      );
      display.disabled = !message.display.available;
      sourcePicker.replaceChildren(
        display,
        ...message.simulators.map((simulator) => {
          const label = `${simulator.name} · ${simulator.runtime}${simulator.state === 'booted' ? '' : ` (${simulator.state})`}`;
          return new Option(label, simulator.udid);
        }),
      );
      if (selected) {
        sourcePicker.value = selected;
        return;
      }
      // The desktop is never picked on the viewer's behalf: showing it is the user's choice.
      const target =
        message.simulators.find((simulator) => simulator.udid === preferredUdid) ??
        message.simulators.find((simulator) => simulator.state === 'booted');
      if (target) selectSource(target.udid);
      else {
        sourcePicker.value = '';
        lastError =
          message.simulatorsUnavailableReason ?? 'Pick the desktop or a Simulator to boot.';
      }
      break;
    }
    case 'boot-progress': {
      const name = [...sourcePicker.options].find((option) => option.value === message.udid)?.text;
      lastError = message.state === 'booting' ? `Booting ${name ?? message.udid}…` : '';
      break;
    }
    case 'selected': {
      streaming = message.source.kind === 'display' ? DISPLAY_OPTION : message.source.udid;
      lastError = '';
      break;
    }
    case 'audio': {
      soundOn = message.enabled;
      if (!soundOn) audioPlayer.stop();
      showSound();
      break;
    }
    case 'consent': {
      lastError =
        message.state === 'pending'
          ? 'Waiting for the person at the Mac to allow the desktop…'
          : '';
      break;
    }
    case 'error': {
      lastError = `${message.code}: ${message.message}`;
      // Refused: the previous source is still streaming, so the picker goes back to it.
      if (message.code === 'consent_denied') {
        selected = streaming;
        sourcePicker.value = streaming ?? '';
      }
      break;
    }
  }
};

window.addEventListener('message', (event) => {
  if (event.data !== STREAM_VIEWER_PORT_CHANNEL || !event.ports[0]) return;
  port = event.ports[0];
  port.onmessage = ({ data }: MessageEvent<HostToViewerMessage>) => {
    if (data.type === 'access-unit') onAccessUnit(data);
    else if (data.type === 'audio') audioPlayer.push(data.data);
    else if (data.type === 'stats') hostStats = data;
    else if (data.type === 'control') onControl(data.message);
    else if (data.type === 'clipboard') void onClipboardResult(data);
    else lastError = data.message;
  };
  void VideoDecoder.isConfigSupported({
    codec: HEVC_PROBE_CODEC,
    hardwareAcceleration: 'prefer-hardware',
  })
    .then((support) => support.supported === true)
    .catch(() => false)
    .then((hevc) =>
      send({
        decoders: { h264: true, hevc },
        type: 'hello',
        viewerName,
        viewport: {
          height: Math.round(screen.height * devicePixelRatio),
          width: Math.round(screen.width * devicePixelRatio),
        },
      }),
    );
});

setInterval(() => {
  // Until the first keyframe decodes, keep asking: the first request can race the connection.
  if (port && selected && decoder?.state !== 'configured') requestKeyframe();
  metrics.fps = metrics.framesThisSecond;
  metrics.framesThisSecond = 0;
  const publisher = hostStats?.publisher;
  audioSummary = audioPlayer.tick();
  const lines = [
    `${configuredCodec ?? 'no codec'} · ${metrics.fps} fps · decode ${metrics.decodeMs.toFixed(1)}ms · host→view ${metrics.hostToViewerMs}ms`,
    soundOn
      ? `sound · played ${audioSummary.played}/s · dropped ${audioSummary.dropped} · ${Number.isFinite(audioSummary.levelDb) ? `${audioSummary.levelDb.toFixed(1)} dBFS` : 'silent'}`
      : '',
    hostStats
      ? `net ${hostStats.rttMs.toFixed(1)}ms · received ${hostStats.received}`
      : 'waiting for host…',
    publisher
      ? `encode ${publisher.encodeP50Ms.toFixed(1)}ms · ${(publisher.bitrate / 1e6).toFixed(1)} Mbps · captured ${publisher.captured} (dropped enc ${publisher.encoderDropped} / queue ${publisher.queueDropped}) · sent ${publisher.sent} · PLI ${publisher.keyframeRequests} · audio ${publisher.audioSent}`
      : '',
    probe.summary,
    clipboardStatus,
    lastError,
  ];
  statsView.textContent = lines.filter(Boolean).join('\n');
}, 1000);
