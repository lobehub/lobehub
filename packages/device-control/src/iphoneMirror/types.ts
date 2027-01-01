import { type AuvRunCommandResult } from '../computerUse';

/**
 * Tool identifier a desktop device lists in `supportedTools` when it can
 * operate a mirrored iPhone via macOS iPhone Mirroring (`com.apple.ScreenContinuity`).
 */
export const PHONE_USE_IDENTIFIER = 'lobe-phone-use';

export const IPHONE_MIRRORING_BUNDLE_ID = 'com.apple.ScreenContinuity';
export const IPHONE_MIRRORING_APP_PATH = '/System/Applications/iPhone Mirroring.app';

export const PHONE_USE_API_NAMES = [
  'getStatus',
  'connect',
  'observe',
  'openApp',
  'tap',
  'swipe',
  'typeText',
  'pressShortcut',
  'requestUserTakeover',
] as const;

export type PhoneUseApiName = (typeof PHONE_USE_API_NAMES)[number];

export type PhoneMirrorPermissionKey = 'accessibility' | 'automation' | 'screen';

export type PhoneMirrorShortcut =
  'home' | 'app_switcher' | 'spotlight' | 'enter' | 'escape' | 'backspace';

export type PhoneMirrorSwipeDirection = 'up' | 'down' | 'left' | 'right';
export type PhoneMirrorSwipeDistance = 'short' | 'medium' | 'long';
export type PhoneMirrorSwipeMode = 'auto' | 'scroll' | 'drag';
export type PhoneMirrorInputPolicy = 'foreground-preferred' | 'background-preferred';
export type PhoneMirrorTypeMethod = 'auto' | 'paste' | 'type';
export type PhoneMirrorTakeoverReason =
  'unlock' | 'authentication' | 'captcha' | 'payment' | 'mirror_connect' | 'other';

export interface PhoneMirrorRect {
  height: number;
  width: number;
  x: number;
  y: number;
}

export interface PhoneMirrorWindowInfo {
  applicationId: string;
  appName?: string;
  frame: PhoneMirrorRect;
  id: string;
  isFocused: boolean;
  isMinimized: boolean;
  isVisible: boolean;
  title: string | null;
}

export interface PhoneMirrorPermissions {
  accessibility: string;
  automation: string;
  screenRecording: string;
}

export interface PhoneMirrorCaptureMeta {
  pixelHeight?: number;
  pixelWidth?: number;
  scaleFactor?: number;
  screenshotPath?: string;
  windowFrame?: PhoneMirrorRect;
}

export interface PhoneMirrorTextMatch {
  bounds: PhoneMirrorRect;
  confidence?: number;
  normalizedCenter?: { x: number; y: number };
  text: string;
}

export interface PhoneMirrorStatusResult {
  available: boolean;
  backend: 'iphone-mirror';
  bundleId: string;
  missingPermissions: PhoneMirrorPermissionKey[];
  nextStep: string;
  permissions?: PhoneMirrorPermissions;
  platform: string;
  status: 'ready' | 'mirror_not_running' | 'permissions_missing' | 'unsupported_platform';
  window?: PhoneMirrorWindowInfo;
}

export interface PhoneMirrorConnectParams {
  launchIfClosed?: boolean;
  timeoutMs?: number;
}

export interface PhoneMirrorConnectResult {
  backend: 'iphone-mirror';
  capture?: PhoneMirrorCaptureMeta;
  launched: boolean;
  missingPermissions?: PhoneMirrorPermissionKey[];
  nextStep: string;
  status: 'connected' | 'mirror_not_running' | 'permissions_missing' | 'unsupported_platform';
  window?: PhoneMirrorWindowInfo;
}

export interface PhoneMirrorObserveParams {
  findText?: string;
}

export interface PhoneMirrorObserveResult {
  backend: 'iphone-mirror';
  capture: PhoneMirrorCaptureMeta;
  matches?: PhoneMirrorTextMatch[];
  nextStep: string;
  window: PhoneMirrorWindowInfo;
}

export interface PhoneMirrorOpenAppParams {
  appName: string;
  method?: PhoneMirrorTypeMethod;
  settleMs?: number;
}

export interface PhoneMirrorOpenAppResult {
  appName: string;
  backend: 'iphone-mirror';
  capture?: PhoneMirrorCaptureMeta;
  methodUsed: 'paste' | 'type';
  nextStep: string;
  window: PhoneMirrorWindowInfo;
}

export interface PhoneMirrorTapParams {
  captureAfter?: boolean;
  doubleTap?: boolean;
  index?: number;
  inputPolicy?: PhoneMirrorInputPolicy;
  normalized?: boolean;
  text?: string;
  x?: number;
  y?: number;
}

export interface PhoneMirrorTapResult {
  backend: 'iphone-mirror';
  capture?: PhoneMirrorCaptureMeta;
  method: 'ocr_text' | 'point';
  nextStep: string;
  target: {
    index?: number;
    normalized?: boolean;
    text?: string;
    x?: number;
    y?: number;
  };
  window: PhoneMirrorWindowInfo;
}

export interface PhoneMirrorSwipeParams {
  captureAfter?: boolean;
  direction: PhoneMirrorSwipeDirection;
  distance?: PhoneMirrorSwipeDistance;
  durationMs?: number;
  mode?: PhoneMirrorSwipeMode;
  x?: number;
  y?: number;
}

export interface PhoneMirrorSwipeResult {
  backend: 'iphone-mirror';
  capture?: PhoneMirrorCaptureMeta;
  direction: PhoneMirrorSwipeDirection;
  distance: PhoneMirrorSwipeDistance;
  modeUsed: 'scroll' | 'drag';
  nextStep: string;
  window: PhoneMirrorWindowInfo;
}

export interface PhoneMirrorTypeTextParams {
  captureAfter?: boolean;
  method?: PhoneMirrorTypeMethod;
  submit?: boolean;
  text: string;
}

export interface PhoneMirrorTypeTextResult {
  backend: 'iphone-mirror';
  capture?: PhoneMirrorCaptureMeta;
  length: number;
  methodUsed: 'paste' | 'type';
  nextStep: string;
  submitted: boolean;
  window: PhoneMirrorWindowInfo;
}

export interface PhoneMirrorPressShortcutParams {
  captureAfter?: boolean;
  shortcut: PhoneMirrorShortcut;
}

export interface PhoneMirrorPressShortcutResult {
  backend: 'iphone-mirror';
  capture?: PhoneMirrorCaptureMeta;
  keys: string[];
  nextStep: string;
  shortcut: PhoneMirrorShortcut;
  window: PhoneMirrorWindowInfo;
}

export interface PhoneMirrorTakeoverParams {
  instructions: string;
  reason: PhoneMirrorTakeoverReason;
}

export interface PhoneMirrorTakeoverResult {
  backend: 'iphone-mirror';
  instructions: string;
  nextStep: string;
  reason: PhoneMirrorTakeoverReason;
  status: 'awaiting_user_takeover';
}

export interface PhoneMirrorActionResult<T = unknown> {
  action: PhoneUseApiName;
  data?: T;
  error?: string;
  missingPermissions?: PhoneMirrorPermissionKey[];
  ok: boolean;
}

export interface IphoneMirrorHost {
  appExists?: (appPath: string) => Promise<boolean>;
  launchMirrorApp?: (bundleId: string) => Promise<void>;
  platform?: NodeJS.Platform;
  runAuv: (argv: string[]) => Promise<AuvRunCommandResult>;
  sleep?: (ms: number) => Promise<void>;
}
