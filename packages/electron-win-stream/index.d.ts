/** Whether the Windows addon loaded: false on every other platform and in a shell without it. */
export function isSupported(): boolean;

/** Whether the loaded addon has this function: a newer core can run on an older shell. */
export function has(name: string): boolean;

/**
 * Raises this process's system timer to 1 ms (`timeBeginPeriod(1)`) for its lifetime, so the
 * streaming transport's 2 ms video pacer runs on time; true when the timer is raised.
 */
export function raiseTimerResolution(): boolean;

export interface DisplayStreamOptions {
  /** Target bitrate in bits per second. Defaults to 8 Mbps. */
  bitrate?: number;
  /** Only H.264 on Windows; anything else throws. */
  codec?: 'h264' | 'hevc';
  frameRate?: number;
  /** Output size in pixels (even); the display is scaled to it. */
  height: number;
  width: number;
}

export interface EncodedVideoFrame {
  /** QueryPerformanceCounter clock in microseconds when the frame was captured. */
  captureUs: number;
  /** AVCC access unit: each NAL unit is prefixed by its 4-byte big-endian length. */
  data: Buffer;
  encodedUs: number;
  height: number;
  key: boolean;
  /** Raw SPS/PPS NAL units; present on keyframes. */
  paramSets?: Buffer[];
  width: number;
}

export type VideoStreamEvent =
  /** Capture ended on its own: the display went away, or no encoder could continue. */
  | { message: string; type: 'stopped' }
  /** A hardware encoder produced nothing and the next one (at last the software one) took over. */
  | { from: string; type: 'encoder-fallback' };

export interface VideoStream {
  close: () => void;
  requestKeyframe: () => void;
  setBitrate: (bitsPerSecond: number) => void;
  stats: () => {
    /** The Media Foundation encoder in use. */
    encoder: string;
    encoderDropped: number;
    hardwareEncoder: boolean;
    queueDropped: number;
  };
}

/**
 * The primary display through Windows.Graphics.Capture (cursor included, idle frames skipped),
 * scaled to width × height and encoded to H.264 by the first hardware Media Foundation encoder that
 * produces output, else Microsoft's software encoder. Throws when capture cannot start.
 */
export function openDisplayStream(
  options: DisplayStreamOptions,
  handlers: {
    onAudio?: unknown;
    onEvent?: (event: VideoStreamEvent) => void;
    onFrame: (frame: EncodedVideoFrame) => void;
  },
): VideoStream;

export type MouseButton = 'left' | 'middle' | 'right';
export type PressPhase = 'down' | 'up';

/**
 * Mouse and keyboard on the primary display through SendInput; points are 0..1 of it. Keys are
 * set-1 scan codes (0xE0xx for extended keys), so the Windows layout and input method apply.
 */
export interface DisplayInput {
  button: (name: MouseButton, phase: PressPhase, x: number, y: number) => void;
  /** Releases every key and button still held. */
  close: () => void;
  /** A second down without an up is an autorepeat. */
  key: (scanCode: number, phase: PressPhase) => void;
  move: (x: number, y: number) => void;
  /** Pixel deltas with WheelEvent's sign. */
  wheel: (dx: number, dy: number, x: number, y: number) => void;
}

export function openDisplayInput(): DisplayInput;

export interface MainDisplay {
  height: number;
  /** Native pixels of the current mode. */
  pixelHeight: number;
  pixelWidth: number;
  /** Global position and size in points (pixels at 100% scaling). */
  width: number;
  x: number;
  y: number;
}

export function mainDisplay(): MainDisplay;

export interface DisplayPermissions {
  accessibility: boolean;
  screenRecording: boolean;
}

/** Always both allowed: Windows asks for no permission to capture the screen or send input. */
export function displayPermissions(): DisplayPermissions;
export function requestDisplayPermissions(): DisplayPermissions;

/** Whether the input desktop is not the user's: the lock screen, a UAC prompt, Ctrl+Alt+Del. */
export function screenLocked(): boolean;

/** Always false: any input wakes a sleeping display. */
export function displayAsleep(): boolean;

/** Keeps the display on and the system awake, as a person at the PC would. */
export function declareUserActivity(): boolean;
