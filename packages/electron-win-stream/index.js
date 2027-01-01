/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

const binding =
  process.platform === 'win32' && process.type !== 'renderer'
    ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
    : null;

const isSupported = () => !!binding;

const requireBinding = () => {
  if (!binding) throw new Error('Device streaming is only available on Windows');
  return binding;
};

/** Whether this addon build has a function: a newer core can run on an older shell. */
const has = (name) => !!binding && typeof binding[name] === 'function';

const raiseTimerResolution = () => (binding ? binding.raiseTimerResolution() : false);

const parseEvents = (listener) => (json) => {
  let event;
  try {
    event = JSON.parse(json);
  } catch {
    return;
  }
  listener?.(event);
};

// H.264 from the primary display; `onAudio` is ignored (no sound capture on Windows yet).
const openDisplayStream = (options, handlers) =>
  new (requireBinding().VideoStream)(
    { ...options, kind: 'display' },
    handlers.onFrame,
    parseEvents(handlers.onEvent),
  );

const openDisplayInput = () => new (requireBinding().DisplayInput)();

const mainDisplay = () => requireBinding().mainDisplay();

// Windows asks for no permission to capture the screen or to send input.
const displayPermissions = () => ({ accessibility: true, screenRecording: true });

const requestDisplayPermissions = () => displayPermissions();

const screenLocked = () => requireBinding().screenLocked();

// A sleeping display is woken by any input; there is nothing to report before that.
const displayAsleep = () => false;

const declareUserActivity = () => requireBinding().declareUserActivity();

module.exports = {
  declareUserActivity,
  displayAsleep,
  displayPermissions,
  has,
  isSupported,
  mainDisplay,
  openDisplayInput,
  openDisplayStream,
  raiseTimerResolution,
  requestDisplayPermissions,
  screenLocked,
};
