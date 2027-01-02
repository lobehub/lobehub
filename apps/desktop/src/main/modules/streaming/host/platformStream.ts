import * as macStream from '@lobechat/electron-mac-stream';

import { macKeyCodeForCode } from '../input/keycodes';

type MacStream = typeof macStream;

/** The addon functions the publisher calls, with the Mac addon's types. */
type StreamFunctions = Pick<
  MacStream,
  | 'currentCursor'
  | 'declareUserActivity'
  | 'displayAsleep'
  | 'displayPermissions'
  | 'dropFiles'
  | 'focusWindow'
  | 'listWindows'
  | 'lockScreen'
  | 'mainDisplay'
  | 'openDisplayInput'
  | 'openDisplayStream'
  | 'openProcessAudio'
  | 'openSimulatorInput'
  | 'openSimulatorStream'
  | 'openWindowStream'
  | 'requestDisplayPermissions'
  | 'screenLocked'
  | 'tapKey'
  | 'typeText'
  | 'windowAtPoint'
  | 'windowFrame'
>;

/** What this publisher can stream and do beyond the H.264 display. */
export interface StreamPlatformSupport {
  android: boolean;
  /** The display's and a Simulator's sound. */
  audio: boolean;
  clipboard: boolean;
  /** The pointer's shape sent to the viewer. */
  cursor: boolean;
  /** Files dropped onto the picture. */
  files: boolean;
  hevc: boolean;
  simulators: boolean;
  /** Typing the password into the lock screen for the viewer. */
  unlock: boolean;
  windows: boolean;
}

export interface StreamPlatform extends StreamFunctions {
  /** The key code `openDisplayInput().key` takes for a KeyboardEvent.code. */
  keyCodeForCode: (code: string) => number | undefined;
  name: NodeJS.Platform;
  supports: StreamPlatformSupport;
}

/**
 * The capture backend for this platform: electron-mac-stream. Only a Mac publishes from the app;
 * Windows publishes through its remote control service (LobeHub Cloud's native/remote-control-win), not from here.
 */
export const createStreamPlatform = (
  platform: NodeJS.Platform,
  mac: MacStream = macStream,
): StreamPlatform => {
  return {
    currentCursor: mac.currentCursor,
    declareUserActivity: mac.declareUserActivity,
    displayAsleep: mac.displayAsleep,
    displayPermissions: mac.displayPermissions,
    dropFiles: mac.dropFiles,
    focusWindow: mac.focusWindow,
    keyCodeForCode: macKeyCodeForCode,
    listWindows: mac.listWindows,
    lockScreen: mac.lockScreen,
    mainDisplay: mac.mainDisplay,
    name: platform,
    openDisplayInput: mac.openDisplayInput,
    openDisplayStream: mac.openDisplayStream,
    openProcessAudio: mac.openProcessAudio,
    openSimulatorInput: mac.openSimulatorInput,
    openSimulatorStream: mac.openSimulatorStream,
    openWindowStream: mac.openWindowStream,
    requestDisplayPermissions: mac.requestDisplayPermissions,
    screenLocked: mac.screenLocked,
    supports: {
      android: true,
      audio: true,
      clipboard: true,
      cursor: true,
      files: true,
      hevc: true,
      simulators: true,
      unlock: true,
      windows: true,
    },
    tapKey: mac.tapKey,
    typeText: mac.typeText,
    windowAtPoint: mac.windowAtPoint,
    windowFrame: mac.windowFrame,
  };
};

export const streamPlatform = createStreamPlatform(process.platform);
