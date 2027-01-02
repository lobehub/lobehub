export type VideoCodec = 'h264' | 'hevc';

interface EncodeOptions {
  /** Target bitrate in bits per second. Defaults to 8 Mbps. */
  bitrate?: number;
  codec?: VideoCodec;
  frameRate?: number;
  /**
   * Low-latency rate control (VideoToolbox rtvc encoders). Defaults to true for a Simulator and
   * false for the display, which then gets normal rate control with a DataRateLimits cap.
   */
  lowLatency?: boolean;
}

export interface SimulatorStreamOptions extends EncodeOptions {
  /** Defaults to /Applications/Xcode.app/Contents/Developer; pass `xcode-select -p`. */
  developerDir?: string;
  udid: string;
}

export interface DisplayStreamOptions extends EncodeOptions {
  /** Opus bitrate when `onAudio` is given. Defaults to 64 kbps. */
  audioBitrate?: number;
  /** Output size in pixels; the display is scaled to it. */
  height: number;
  width: number;
}

export interface WindowStreamOptions extends DisplayStreamOptions {
  windowId: number;
}

/** A rectangle in global display points, origin at the main display's top left. */
export interface ScreenFrame {
  height: number;
  width: number;
  x: number;
  y: number;
}

export interface MacWindow {
  app: string;
  bundleId: string;
  frame: ScreenFrame;
  /** CGWindowID. */
  id: number;
  pid: number;
  /** Empty when the app gives the window no title. */
  title: string;
}

export interface EncodedVideoFrame {
  /** Monotonic host clock (mach_absolute_time) in microseconds when the frame was captured. */
  captureUs: number;
  /** AVCC access unit: each NAL unit is prefixed by its 4-byte big-endian length. */
  data: Buffer;
  encodedUs: number;
  height: number;
  key: boolean;
  /** Raw parameter-set NAL units (SPS/PPS, or VPS/SPS/PPS for HEVC); present on keyframes. */
  paramSets?: Buffer[];
  width: number;
}

/** One 20 ms Opus packet (48 kHz stereo), as an RTP payload carries it. */
export interface EncodedAudioPacket {
  /** NowUs clock (same as video captureUs) of its first sample. */
  captureUs: number;
  data: Buffer;
}

export interface AudioStats {
  audioDropped: number;
  /** RMS of the captured sound over about the last second; null before any. */
  audioLevelDb: number | null;
  audioPackets: number;
}

export type VideoStreamEvent =
  /** A Simulator's framebuffer surface was (re)created. */
  | { height: number; surfaceId: number; type: 'surface'; width: number }
  /**
   * The display a foldable Simulator shows its picture on, at the start and after a fold. The
   * frames of a `sideways` one are turned upright, but touches on it are in its own coordinates.
   */
  | { screenId: number; sideways: boolean; type: 'panel' }
  /** Display capture ended on its own: permission revoked, display gone. */
  | { message: string; type: 'stopped' };

export interface VideoStream {
  close: () => void;
  requestKeyframe: () => void;
  setBitrate: (bitsPerSecond: number) => void;
  /** Audio numbers are present on a display stream opened with `onAudio`. */
  stats: () => { encoderDropped: number; queueDropped: number } & Partial<AudioStats>;
}

export type SimulatorButton = 'home' | 'lock' | 'siri' | 'volumeDown' | 'volumeUp';
export type PressPhase = 'down' | 'up';
export type TouchPhase = 'down' | 'move' | 'up';

/** Normalized to the unrotated screen: 0..1 from the left and top edges. */
export interface TouchPoint {
  x: number;
  y: number;
}

export type SimulatorInputEvent = { type: 'hid-ready' } | { message: string; type: 'hid-error' };

export interface SimulatorInput {
  button: (name: SimulatorButton, phase: PressPhase) => void;
  close: () => void;
  /** Opens or closes a foldable Simulator: 0 is closed, 180 flat. Others ignore it. */
  hinge: (degrees: number) => void;
  /** USB HID keyboard usage (page 0x07), e.g. 0x04 for A. */
  key: (usage: number, phase: PressPhase) => void;
  /**
   * One point for a finger, two for a pinch. Events sent before `hid-ready` are dropped. A
   * foldable needs the id of the display it is showing.
   */
  touch: (phase: TouchPhase, points: TouchPoint[], screenId?: number) => void;
}

export type MouseButton = 'left' | 'middle' | 'right';

/** Mouse and keyboard on the main display; points are 0..1 of it. Needs Accessibility. */
export interface DisplayInput {
  button: (name: MouseButton, phase: PressPhase, x: number, y: number) => void;
  /** Releases every key and button still held. */
  close: () => void;
  /** A macOS virtual key code (kVK_*); a second down without an up is an autorepeat. */
  key: (keyCode: number, phase: PressPhase) => void;
  move: (x: number, y: number) => void;
  /** Pixel deltas with WheelEvent's sign. */
  wheel: (dx: number, dy: number, x: number, y: number) => void;
}

export interface MainDisplay {
  height: number;
  /** Native pixels of the current mode. */
  pixelHeight: number;
  pixelWidth: number;
  /** Global position and size in points. */
  width: number;
  x: number;
  y: number;
}

export interface DisplayPermissions {
  accessibility: boolean;
  screenRecording: boolean;
}

export interface PasteboardContent {
  data: Uint8Array;
  mime: 'image/png' | 'text/plain';
}

export function isSupported(): boolean;

/**
 * Reads the Mac's clipboard (or the named pasteboard): an image as PNG, or else UTF-8 text; null
 * when it holds neither. A copied file reads as its name.
 */
export function readPasteboard(name?: string): (PasteboardContent & { data: Buffer }) | null;

/**
 * `readPasteboard` for passing the clipboard on without anyone asking: also null for contents marked
 * concealed (passwords) or transient, copied files, and what Universal Clipboard brought from another
 * device.
 */
export function readSyncablePasteboard(
  name?: string,
): (PasteboardContent & { data: Buffer }) | null;

/** Grows with every change of the clipboard. Reads no contents, so macOS never asks about it. */
export function pasteboardChangeCount(name?: string): number;

/** Whether macOS lets this process read the clipboard without asking the user each time. */
export function pasteboardReadsSilently(name?: string): boolean;

/**
 * Replaces the clipboard's (or the named pasteboard's) contents; throws when they do not decode.
 * `currentHostOnly` keeps them from Universal Clipboard.
 */
export function writePasteboard(
  content: PasteboardContent,
  name?: string,
  options?: { currentHostOnly?: boolean },
): void;

export function displayPermissions(): DisplayPermissions;

/**
 * Asks for whichever display permission is missing: the first request prompts, and every request
 * lists the app under Privacy & Security, where the user turns it on. A grant usually takes effect
 * only in a new process.
 */
export function requestDisplayPermissions(): DisplayPermissions;

/** What taking the keyboard from macOS needs, checked without prompting. */
export interface KeyCapturePermissions {
  /** Post event access: Accessibility, or System & App Protection Override on macOS 27.3. */
  accessibility: boolean;
  inputMonitoring: boolean;
}

export interface KeyCapture {
  /** Gives the keys back to macOS. */
  close: () => void;
}

/**
 * Takes every key from macOS for this app while it is frontmost: system shortcuts such as ⌘Tab and
 * ⌘Space no longer act and reach the focused window as ordinary key events instead. Throws when
 * Input Monitoring or Accessibility is not allowed.
 */
export function openKeyCapture(): KeyCapture;

export function keyCapturePermissions(): KeyCapturePermissions;

/** Asks for whichever is missing, which also lists the app in System Settings. */
export function requestKeyCapturePermissions(): KeyCapturePermissions;

export function mainDisplay(): MainDisplay;

/** What a drop did: `app` owns the window that was under the point, when there was one. */
export interface DropResult {
  app?: string;
  dropped: boolean;
}

/**
 * Drops files at a global point (display points, origin at the main display's top left) as a mouse
 * drag would, in a helper process that briefly moves the pointer. `dropped` is false when nothing
 * there took them. Rejects when the drag could not run; posting the mouse events needs the same
 * permission as remote control.
 */
export function dropFiles(files: string[], point: { x: number; y: number }): Promise<DropResult>;
export function displayAsleep(): boolean;

/** Whether the console session shows the lock screen. */
export function screenLocked(): boolean;

/**
 * Acts as a person touching the Mac: wakes the display and, on the lock screen, brings up the
 * password field so typed keys reach it.
 */
export function declareUserActivity(): boolean;

/** Types characters as keyboard events, independent of the Mac's keyboard layout. Needs Accessibility. */
export function typeText(text: string): void;

/** Presses and releases one key by its macOS virtual key code (kVK_*). Needs Accessibility. */
export function tapKey(keyCode: number): void;

export interface CursorShape {
  /** Identifies the shape: same pixels, hotspot and size give the same hash. */
  hash: string;
  /** Size and hotspot in points. */
  height: number;
  hotX: number;
  hotY: number;
  /** Present only when the shape differs from the hash passed in; at the cursor's best resolution. */
  png?: Buffer;
  width: number;
}

/** The cursor the Mac shows now, whichever app set it; null when none can be read. */
export function currentCursor(knownHash?: string): CursorShape | null;

/** Locks the screen at once; false when the system offers no way to. */
export function lockScreen(): boolean;

/** Points are 0..1 of the main display, or global points on any display with `global`. */
export function openDisplayInput(options?: {
  coordinates?: 'global' | 'main-display';
}): DisplayInput;

/**
 * Streams the main display. With `onAudio` it also captures what the Mac plays (except this
 * process), covered by the same Screen Recording permission.
 */
export function openDisplayStream(
  options: DisplayStreamOptions,
  handlers: {
    onAudio?: (packet: EncodedAudioPacket) => void;
    onEvent?: (event: VideoStreamEvent) => void;
    onFrame: (frame: EncodedVideoFrame) => void;
  },
): VideoStream;

/**
 * Streams one window, whatever covers it, scaled to width × height. With `onAudio` it also captures
 * what its app plays. Stops (`stopped` event) when the window closes.
 */
export function openWindowStream(
  options: WindowStreamOptions,
  handlers: {
    onAudio?: (packet: EncodedAudioPacket) => void;
    onEvent?: (event: VideoStreamEvent) => void;
    onFrame: (frame: EncodedVideoFrame) => void;
  },
): VideoStream;

/** The normal windows on screen, front to back. Needs Screen Recording; throws when it cannot list. */
export function listWindows(): MacWindow[];

/** Where the window is now, or null once it is gone. */
export function windowFrame(id: number): ScreenFrame | null;
export function windowFrame(
  id: number,
  includeTitle: true,
): (ScreenFrame & { title?: string }) | null;

/** Raises the window and brings its app to the front. Needs Accessibility. */
export function focusWindow(id: number): boolean;

/**
 * The window on top at a global point (display points), as a drop there would find it, or null
 * over the desktop. Reads the window server's list, so it may be asked as often as a drag moves.
 */
export function windowAtPoint(
  x: number,
  y: number,
): { app: string; frame: ScreenFrame; id: number } | null;

export type ProcessAudioEvent =
  | { message: string; type: 'audio-error' }
  /** The tap was (re)built over this many audio processes of the tree. */
  | { processes: number; type: 'tap' };

export interface ProcessAudio {
  close: () => void;
  stats: () => AudioStats;
}

/**
 * Captures the sound of `rootPid` and every process under it (a Simulator's launchd_sim) with a Core
 * Audio process tap; the Mac keeps playing it. Needs macOS 14.2 and asks once for "System Audio
 * Recording Only". Processes that start playing later join on their own.
 */
export function openProcessAudio(
  options: { audioBitrate?: number; rootPid: number },
  handlers: {
    onEvent?: (event: ProcessAudioEvent) => void;
    onPacket: (packet: EncodedAudioPacket) => void;
  },
): ProcessAudio;

export function openSimulatorInput(
  options: { developerDir?: string; udid: string },
  handlers?: { onEvent?: (event: SimulatorInputEvent) => void },
): SimulatorInput;

export function openSimulatorStream(
  options: SimulatorStreamOptions,
  handlers: {
    onEvent?: (event: VideoStreamEvent) => void;
    onFrame: (frame: EncodedVideoFrame) => void;
  },
): VideoStream;
