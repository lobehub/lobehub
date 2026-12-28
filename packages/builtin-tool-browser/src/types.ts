export const BrowserIdentifier = 'lobe-browser';

export const BrowserApiName = {
  click: 'click',
  closeTab: 'closeTab',
  fill: 'fill',
  listTabs: 'listTabs',
  navigate: 'navigate',
  press: 'press',
  readPage: 'readPage',
  screenshot: 'screenshot',
  scroll: 'scroll',
  setViewport: 'setViewport',
  snapshot: 'snapshot',
  switchTab: 'switchTab',
} as const;

/** Only in a run whose browser is the sandbox's, and only where the user can sign in to it. */
export const BrowserSignInApiName = {
  forgetSignIns: 'forgetSignIns',
  signIn: 'signIn',
} as const;

export type BrowserApiNameType =
  | (typeof BrowserApiName)[keyof typeof BrowserApiName]
  | (typeof BrowserSignInApiName)[keyof typeof BrowserSignInApiName];

export interface BrowserSignInArgs {
  /** What the user is asked to do there, in their language. */
  reason: string;
  url: string;
}

export interface BrowserPageState {
  title?: string;
  url?: string;
}

export interface BrowserNavigateState extends BrowserPageState {
  /** Set when the page was opened in a new tab. */
  tabId?: string;
}

export interface BrowserSnapshotState extends BrowserPageState {
  snapshot: string;
}

export interface BrowserClickState extends BrowserPageState {}

export interface BrowserScreenshotState {
  /**
   * Inline capture, produced by the client executor. The server-proxied path
   * stores the image instead and sets {@link BrowserScreenshotState.url}, so a
   * consumer must accept either.
   */
  dataUrl?: string;
  height?: number;
  /**
   * The shared tool-image contract the context engine sends to the model:
   * stored artifacts with a `fileId`, or the local executor's inline capture.
   */
  images?: { fileId?: string; mediaType: string; url: string }[];
  /** Accessible URL of the stored capture. */
  url?: string;
  width?: number;
}

export interface BrowserReadPageState extends BrowserPageState {
  content: string;
}

/**
 * Every page action takes an optional tab. Omitted, it acts on the agent's
 * current tab; named, that tab becomes current. `main` is the conversation's
 * first tab, which always exists.
 */
export interface BrowserPageArgs {
  tabId?: string;
}

export interface BrowserTabArgs {
  tabId: string;
}

export interface BrowserTabInfo {
  tabId: string;
  title?: string;
  url?: string;
}

export interface BrowserListTabsState {
  current: string;
  tabs: BrowserTabInfo[];
}

export interface BrowserNavigateArgs extends BrowserPageArgs {
  /** Open the URL in a new tab, which becomes the current tab. */
  newTab?: boolean;
  url: string;
}

export interface BrowserClickArgs extends BrowserPageArgs {
  ref?: string;
  x?: number;
  y?: number;
}

export interface BrowserFillArgs extends BrowserPageArgs {
  /** Code editors only: replace this exact passage instead of the whole text. */
  oldText?: string;
  ref: string;
  submit?: boolean;
  text: string;
}

export interface BrowserPressArgs extends BrowserPageArgs {
  key: string;
}

export interface BrowserScrollArgs extends BrowserPageArgs {
  dx?: number;
  dy: number;
}

export interface BrowserSetViewportArgs extends BrowserPageArgs {
  height?: number;
  width?: number;
}
