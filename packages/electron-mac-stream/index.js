/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

const binding =
  process.platform === 'darwin' && process.type !== 'renderer'
    ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
    : null;

const isSupported = () => !!binding;

const parseEvents = (listener) => (json) => {
  let event;
  try {
    event = JSON.parse(json);
  } catch {
    return;
  }
  listener?.(event);
};

const requireBinding = () => {
  if (!binding) throw new Error('Device streaming is only available on macOS');
  return binding;
};

const openStream = (options, handlers) =>
  handlers.onAudio
    ? new (requireBinding().VideoStream)(
        options,
        handlers.onFrame,
        parseEvents(handlers.onEvent),
        handlers.onAudio,
      )
    : new (requireBinding().VideoStream)(options, handlers.onFrame, parseEvents(handlers.onEvent));

const openSimulatorStream = (options, handlers) =>
  openStream({ ...options, kind: 'simulator' }, handlers);

// Normal rate control by default: the rtvc encoders cannot hold 4K60 (M0 measurement).
const openDisplayStream = (options, handlers) =>
  openStream({ lowLatency: false, ...options, kind: 'display' }, handlers);

const openWindowStream = (options, handlers) =>
  openStream({ lowLatency: false, ...options, kind: 'window' }, handlers);

const listWindows = () => requireBinding().listWindows();

const windowFrame = (id, includeTitle) => requireBinding().windowFrame(id, includeTitle);

const focusWindow = (id) => requireBinding().focusWindow(id);

const openDisplayInput = (options = {}) => new (requireBinding().DisplayInput)(options);

const openProcessAudio = (options, handlers) =>
  new (requireBinding().AudioTap)(options, handlers.onPacket, parseEvents(handlers.onEvent));

const mainDisplay = () => requireBinding().mainDisplay();

const displayPermissions = () => requireBinding().displayPermissions();

const requestDisplayPermissions = () => requireBinding().requestDisplayPermissions();

const readPasteboard = (name) => requireBinding().readPasteboard(name);

const readSyncablePasteboard = (name) => requireBinding().readSyncablePasteboard(name);

const pasteboardChangeCount = (name) => requireBinding().pasteboardChangeCount(name);

const pasteboardReadsSilently = (name) => requireBinding().pasteboardReadsSilently(name);

const screenLocked = () => requireBinding().screenLocked();

const displayAsleep = () => requireBinding().displayAsleep();
const declareUserActivity = () => requireBinding().declareUserActivity();

const typeText = (text) => requireBinding().typeText(text);

const tapKey = (keyCode) => requireBinding().tapKey(keyCode);

const lockScreen = () => requireBinding().lockScreen();

const currentCursor = (knownHash) => requireBinding().currentCursor(knownHash);

const writePasteboard = (content, name, { currentHostOnly = false } = {}) => {
  if (!requireBinding().writePasteboard(content.mime, content.data, name, currentHostOnly)) {
    throw new Error(
      content.mime === 'image/png' ? 'The image could not be read.' : 'The text is not UTF-8.',
    );
  }
};

// HID consumer-page usages dtuhidd accepts for hardware buttons (meta/idb SimulatorHIDButtonIdentity).
const SIMULATOR_BUTTONS = {
  home: 0x40,
  lock: 0x30,
  siri: 0xcf,
  volumeDown: 0xea,
  volumeUp: 0xe9,
};
const CONSUMER_PAGE = 0x0c;

const openSimulatorInput = (options, handlers = {}) => {
  const native = new (requireBinding().SimulatorInput)(options, parseEvents(handlers.onEvent));
  return {
    button: (name, phase) => {
      const usage = SIMULATOR_BUTTONS[name];
      if (usage === undefined) throw new Error(`Unknown Simulator button: ${name}`);
      native.button(CONSUMER_PAGE, usage, phase);
    },
    close: () => native.close(),
    key: (usage, phase) => native.key(usage, phase),
    hinge: (degrees) => native.hinge(Math.min(180, Math.max(0, degrees))),
    touch: (phase, points, screenId) => native.touch(phase, points, screenId),
  };
};

module.exports = {
  displayPermissions,
  focusWindow,
  isSupported,
  listWindows,
  mainDisplay,
  openDisplayInput,
  requestDisplayPermissions,
  openDisplayStream,
  openProcessAudio,
  openSimulatorInput,
  openSimulatorStream,
  openWindowStream,
  pasteboardChangeCount,
  pasteboardReadsSilently,
  readPasteboard,
  readSyncablePasteboard,
  currentCursor,
  declareUserActivity,
  displayAsleep,
  lockScreen,
  screenLocked,
  tapKey,
  typeText,
  windowFrame,
  writePasteboard,
};
