import { type ChildProcess, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import net from 'node:net';

import type {
  EncodedVideoFrame,
  VideoStream,
  VideoStreamEvent,
} from '@lobechat/electron-mac-stream';

import { ANDROID_BUTTON_KEYCODES, androidKeycodeForCode, MetaState } from './keycodes';
import {
  encodeKeycode,
  encodeResetVideo,
  encodeScroll,
  encodeSetClipboard,
  encodeTouch,
  isParameterSet,
  KEY_ACTION,
  MOTION_ACTION,
  POINTER_ID_GENERIC_FINGER,
  POINTER_ID_VIRTUAL_FINGER,
  type ScrcpyPosition,
  ScrcpyVideoDemuxer,
  serverArguments,
  splitAnnexB,
  toAvcc,
} from './scrcpyProtocol';

const DEVICE_SERVER_PATH = '/data/local/tmp/lobehub-scrcpy-server.jar';
/** The forward tunnel accepts before the server listens: retry until its dummy byte arrives. */
const CONNECT_ATTEMPTS = 100;
const CONNECT_RETRY_MS = 100;
/** A keyframe request restarts the phone's encoder; more often than this only adds stalls. */
const MIN_RESET_INTERVAL_MS = 1000;

type Adb = (args: string[], timeout?: number) => Promise<string>;

export type AndroidButton = keyof typeof ANDROID_BUTTON_KEYCODES;

/** Input for the streamed phone; points are normalized 0..1 to its current picture. */
export interface AndroidInput {
  button: (name: AndroidButton, phase: 'down' | 'up') => void;
  close: () => void;
  key: (code: string, phase: 'down' | 'up') => void;
  scroll: (point: { x: number; y: number }, dx: number, dy: number) => void;
  /** Puts `text` on the phone's clipboard; `paste` also pastes it into the focused field, which
   * types any language (key events only cover a US keyboard). */
  setClipboard: (text: string, paste: boolean) => void;
  touch: (phase: 'down' | 'move' | 'up', points: Array<{ x: number; y: number }>) => void;
}

export interface AndroidStreamOptions {
  adb: Adb;
  /** The adb executable and serial, for the long-running server process. */
  adbPath: string;
  bitRate: number;
  maxFps: number;
  maxSize: number;
  serial: string;
  /** Local path of the scrcpy server jar pushed to the phone. */
  serverPath: string;
}

export interface AndroidStreamHandlers {
  onEvent: (event: VideoStreamEvent) => void;
  onFrame: (frame: EncodedVideoFrame) => void;
}

const nowUs = () => Number(process.hrtime.bigint() / 1000n);

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Connects to the forwarded port and waits for the server's first byte, retrying until it listens. */
const connectFirstSocket = async (port: number, signal: AbortSignal): Promise<net.Socket> => {
  for (let attempt = 0; attempt < CONNECT_ATTEMPTS; attempt++) {
    if (signal.aborted) throw new Error('The phone did not start the streaming helper.');
    const socket = await new Promise<net.Socket | undefined>((resolve) => {
      const candidate = net.connect({ host: '127.0.0.1', port });
      const fail = () => {
        candidate.destroy();
        resolve(undefined);
      };
      candidate.once('error', fail);
      candidate.once('close', fail);
      // Without a server behind it, adb accepts and then closes: only a real byte proves it is up.
      candidate.once('readable', () => {
        const byte = candidate.read(1) as Buffer | null;
        if (!byte) return fail();
        candidate.removeListener('error', fail);
        candidate.removeListener('close', fail);
        resolve(candidate);
      });
    });
    if (socket) return socket;
    await delay(CONNECT_RETRY_MS);
  }
  throw new Error('The phone did not start the streaming helper.');
};

const connectSocket = (port: number) =>
  new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.removeListener('error', reject);
      resolve(socket);
    });
    socket.once('error', reject);
  });

/**
 * Mirrors and controls one phone over adb with scrcpy's server: pushes the jar, starts it through a
 * forward tunnel, and turns its H.264 stream into the frames the transport sends. Input goes back on
 * scrcpy's control socket. The encoder's bitrate is fixed when it starts, so rate control is a no-op;
 * a keyframe request resets the encoder.
 */
export const openAndroidStream = async (
  options: AndroidStreamOptions,
  handlers: AndroidStreamHandlers,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ input: AndroidInput; stream: VideoStream }> => {
  const scid = randomInt(0, 0x7f_ff_ff_ff).toString(16).padStart(8, '0');
  await options.adb(['push', options.serverPath, DEVICE_SERVER_PATH], 60_000);
  const port = Number(
    (await options.adb(['forward', 'tcp:0', `localabstract:scrcpy_${scid}`])).trim(),
  );
  if (!Number.isInteger(port) || port <= 0)
    throw new Error('adb could not open a tunnel to the phone.');

  let server: ChildProcess | undefined;
  let video: net.Socket | undefined;
  let control: net.Socket | undefined;
  let closed = false;
  let connected = false;
  let startupError: string | undefined;
  const startup = new AbortController();
  const removeForward = () =>
    void options.adb(['forward', '--remove', `tcp:${port}`]).catch(() => {});
  const close = () => {
    if (closed) return;
    closed = true;
    video?.destroy();
    control?.destroy();
    server?.kill();
    removeForward();
  };

  try {
    server = spawn(
      options.adbPath,
      [
        '-s',
        options.serial,
        'shell',
        `CLASSPATH=${DEVICE_SERVER_PATH}`,
        'app_process',
        '/',
        'com.genymobile.scrcpy.Server',
        ...serverArguments({
          bitRate: options.bitRate,
          codec: 'h264',
          maxFps: options.maxFps,
          maxSize: options.maxSize,
          scid,
        }),
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let serverLog = '';
    const keepLog = (chunk: Buffer) => {
      serverLog = (serverLog + chunk.toString()).slice(-2000);
    };
    server.stdout?.on('data', keepLog);
    server.stderr?.on('data', keepLog);
    server.once('exit', (code) => {
      const message =
        `The phone's streaming helper stopped (${code ?? 'signal'}). ${serverLog.trim().split('\n').at(-1) ?? ''}`.trim();
      // Before the sockets are up this fails the opening itself, without waiting out the retries.
      if (!connected) {
        startupError = message;
        startup.abort();
        return;
      }
      if (closed) return;
      handlers.onEvent({ message, type: 'stopped' });
      close();
    });

    video = await connectFirstSocket(port, AbortSignal.any([signal, startup.signal]));
    // Until the stream's own handlers are attached below, a socket error must not go unhandled.
    video.on('error', () => {});
    control = await connectSocket(port);
    connected = true;
  } catch (error) {
    close();
    throw new Error(startupError ?? (error as Error).message, { cause: error });
  }

  // The server writes clipboard and acknowledgement messages back; none is used yet.
  control.on('data', () => {});
  control.on('error', () => close());

  let size = { height: 0, width: 0 };
  let paramSets: Buffer[] = [];
  const demuxer = new ScrcpyVideoDemuxer({ dummyByte: false });
  const stop = (message: string) => {
    if (closed) return;
    handlers.onEvent({ message, type: 'stopped' });
    close();
  };
  video.on('data', (chunk: Buffer) => {
    let events;
    try {
      events = demuxer.push(chunk);
    } catch (error) {
      stop((error as Error).message);
      return;
    }
    for (const event of events) {
      if (event.type === 'disabled') {
        stop(
          event.error
            ? 'The phone could not encode its screen.'
            : 'The phone turned its video stream off.',
        );
        return;
      }
      if (event.type === 'session') size = { height: event.height, width: event.width };
      if (event.type !== 'packet' || size.width === 0) continue;
      const nalUnits = splitAnnexB(event.data);
      if (event.config) {
        paramSets = nalUnits.filter((nal) => isParameterSet('h264', nal));
        continue;
      }
      const inline = nalUnits.filter((nal) => isParameterSet('h264', nal));
      if (inline.length > 0) paramSets = inline;
      const media = nalUnits.filter((nal) => !isParameterSet('h264', nal));
      if (media.length === 0) continue;
      const at = nowUs();
      handlers.onFrame({
        captureUs: at,
        data: toAvcc(media),
        encodedUs: at,
        height: size.height,
        key: event.key,
        paramSets: event.key ? paramSets : undefined,
        width: size.width,
      });
    }
  });
  video.on('error', (error) => stop(error.message));
  video.on('close', () => stop('The phone disconnected.'));

  const send = (message: Buffer) => {
    if (!closed) control?.write(message);
  };
  const positionOf = (point: { x: number; y: number }): ScrcpyPosition => ({
    height: size.height,
    width: size.width,
    x: point.x * size.width,
    y: point.y * size.height,
  });

  let lastResetMs = -Infinity;
  const stream: VideoStream = {
    close,
    requestKeyframe: () => {
      const now = Date.now();
      if (now - lastResetMs < MIN_RESET_INTERVAL_MS) return;
      lastResetMs = now;
      send(encodeResetVideo());
    },
    // The phone's encoder keeps the bitrate it started with.
    setBitrate: () => {},
    stats: () => ({ encoderDropped: 0, queueDropped: 0 }),
  };

  const meta = new MetaState();
  let clipboardSequence = 0n;
  const fingers = [POINTER_ID_GENERIC_FINGER, POINTER_ID_VIRTUAL_FINGER];
  let touching = 0;
  const input: AndroidInput = {
    button: (name, phase) => send(encodeKeycode(KEY_ACTION[phase], ANDROID_BUTTON_KEYCODES[name])),
    close: () => {},
    key: (code, phase) => {
      const state = meta.update(code, phase);
      const keycode = androidKeycodeForCode(code);
      if (keycode !== undefined) send(encodeKeycode(KEY_ACTION[phase], keycode, state));
    },
    setClipboard: (text, paste) => send(encodeSetClipboard(++clipboardSequence, text, paste)),
    scroll: (point, dx, dy) => {
      if (size.width > 0) send(encodeScroll(positionOf(point), dx, dy));
    },
    touch: (phase, points) => {
      if (size.width === 0) return;
      // A second finger joining or leaving is its own down/up; the server turns it into a pointer
      // event of the gesture already in progress.
      if (phase === 'move') {
        points.forEach((point, index) =>
          send(encodeTouch(MOTION_ACTION.move, fingers[index], positionOf(point), 1)),
        );
        return;
      }
      if (phase === 'down') {
        points.forEach((point, index) => {
          if (index >= touching)
            send(encodeTouch(MOTION_ACTION.down, fingers[index], positionOf(point), 1));
        });
        touching = Math.max(touching, points.length);
        return;
      }
      points.forEach((point, index) =>
        send(encodeTouch(MOTION_ACTION.up, fingers[index], positionOf(point), 0)),
      );
      touching = 0;
    },
  };

  return { input, stream };
};
