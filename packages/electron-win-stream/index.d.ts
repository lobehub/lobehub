/** Whether the Windows addon loaded: false on every other platform and in a shell without it. */
export function isSupported(): boolean;

/** Whether the loaded addon has this function: a newer core can run on an older shell. */
export function has(name: string): boolean;

/**
 * Raises this process's system timer to 1 ms (`timeBeginPeriod(1)`) for its lifetime, so the
 * streaming transport's 2 ms video pacer runs on time; true when the timer is raised.
 */
export function raiseTimerResolution(): boolean;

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
