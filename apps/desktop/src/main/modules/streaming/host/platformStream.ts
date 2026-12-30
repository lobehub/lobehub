import * as macStream from '@lobechat/electron-mac-stream';
import * as winStream from '@lobechat/electron-win-stream';

import { macKeyCodeForCode } from '../input/keycodes';
import { windowsScanCodeForCode } from '../input/windowsScanCodes';
import { SourceError } from '../sources/sourceManager';

type MacStream = typeof macStream;
type WinStream = typeof winStream;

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

const unavailable = (what: string) => (): never => {
  throw new SourceError('source_unavailable', `${what} cannot be streamed from Windows yet.`);
};

/**
 * The capture backend for this platform. A Mac has everything in electron-mac-stream; Windows has
 * the display (H.264), its input and its lock state in electron-win-stream, and answers the rest as
 * absent (no windows, no Simulators) or unavailable, never by calling the Mac addon.
 */
export const createStreamPlatform = (
  platform: NodeJS.Platform,
  mac: MacStream = macStream,
  win: WinStream = winStream,
): StreamPlatform => {
  if (platform !== 'win32') {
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
  }
  return {
    // The capture draws the pointer into the picture.
    currentCursor: () => null,
    declareUserActivity: win.declareUserActivity,
    displayAsleep: win.displayAsleep,
    displayPermissions: win.displayPermissions,
    dropFiles: () => Promise.reject(new Error('Dropping files onto Windows is not available yet')),
    focusWindow: () => false,
    keyCodeForCode: windowsScanCodeForCode,
    listWindows: () => [],
    lockScreen: () => false,
    mainDisplay: win.mainDisplay,
    name: 'win32',
    openDisplayInput: win.openDisplayInput as unknown as MacStream['openDisplayInput'],
    openDisplayStream: win.openDisplayStream as unknown as MacStream['openDisplayStream'],
    openProcessAudio: unavailable('Sound'),
    openSimulatorInput: unavailable('Simulators'),
    openSimulatorStream: unavailable('Simulators'),
    openWindowStream: unavailable('A single window'),
    requestDisplayPermissions: win.requestDisplayPermissions,
    screenLocked: win.screenLocked,
    supports: {
      android: false,
      audio: false,
      clipboard: false,
      cursor: false,
      files: false,
      hevc: false,
      simulators: false,
      unlock: false,
      windows: false,
    },
    tapKey: () => {},
    typeText: () => {},
    windowAtPoint: () => null,
    windowFrame: (() => null) as MacStream['windowFrame'],
  };
};

export const streamPlatform = createStreamPlatform(process.platform);
