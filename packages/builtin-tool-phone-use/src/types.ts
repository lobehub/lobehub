export const PhoneUseIdentifier = 'lobe-phone-use';

export const PhoneUseApiName = {
  connect: 'connect',
  getStatus: 'getStatus',
  observe: 'observe',
  openApp: 'openApp',
  pressShortcut: 'pressShortcut',
  requestUserTakeover: 'requestUserTakeover',
  swipe: 'swipe',
  tap: 'tap',
  typeText: 'typeText',
} as const;

export type PhoneUseApiNameType = (typeof PhoneUseApiName)[keyof typeof PhoneUseApiName];

export interface PhoneUseBaseParams {
  /** Brief user-facing purpose shown in the tool inspector. */
  reasoning?: string;
}

export interface PhoneUseConnectParams extends PhoneUseBaseParams {
  launchIfClosed?: boolean;
  timeoutMs?: number;
}

export interface PhoneUseObserveParams extends PhoneUseBaseParams {
  findText?: string;
}

export interface PhoneUseOpenAppParams extends PhoneUseBaseParams {
  appName: string;
  method?: 'auto' | 'paste' | 'type';
  settleMs?: number;
}

export interface PhoneUseTapParams extends PhoneUseBaseParams {
  captureAfter?: boolean;
  doubleTap?: boolean;
  index?: number;
  inputPolicy?: 'foreground-preferred' | 'background-preferred';
  normalized?: boolean;
  text?: string;
  x?: number;
  y?: number;
}

export interface PhoneUseSwipeParams extends PhoneUseBaseParams {
  captureAfter?: boolean;
  direction: 'up' | 'down' | 'left' | 'right';
  distance?: 'short' | 'medium' | 'long';
  durationMs?: number;
  mode?: 'auto' | 'scroll' | 'drag';
  x?: number;
  y?: number;
}

export interface PhoneUseTypeTextParams extends PhoneUseBaseParams {
  captureAfter?: boolean;
  method?: 'auto' | 'paste' | 'type';
  submit?: boolean;
  text: string;
}

export interface PhoneUsePressShortcutParams extends PhoneUseBaseParams {
  captureAfter?: boolean;
  shortcut: 'home' | 'app_switcher' | 'spotlight' | 'enter' | 'escape' | 'backspace';
}

export interface PhoneUseRequestTakeoverParams extends PhoneUseBaseParams {
  instructions: string;
  reason: 'unlock' | 'authentication' | 'captcha' | 'payment' | 'mirror_connect' | 'other';
}

export type PhoneUseAnyParams =
  | PhoneUseBaseParams
  | PhoneUseConnectParams
  | PhoneUseObserveParams
  | PhoneUseOpenAppParams
  | PhoneUseTapParams
  | PhoneUseSwipeParams
  | PhoneUseTypeTextParams
  | PhoneUsePressShortcutParams
  | PhoneUseRequestTakeoverParams;
