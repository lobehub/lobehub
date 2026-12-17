import { APP_WINDOW_MIN_SIZE } from '@lobechat/desktop-bridge';

import type { BrowserWindowOpts } from './core/browser/Browser';

export const BrowsersIdentifiers = {
  app: 'app',
  devtools: 'devtools',
  processExplorer: 'processExplorer',
};

export const appBrowsers = {
  app: {
    autoHideMenuBar: true,
    height: 800,
    identifier: 'app',
    keepAlive: true,
    minHeight: APP_WINDOW_MIN_SIZE.height,
    minWidth: APP_WINDOW_MIN_SIZE.width,
    path: '/',
    showOnInit: true,
    titleBarStyle: 'hidden',
    width: 1200,
  },
  devtools: {
    autoHideMenuBar: true,
    fullscreenable: false,
    height: 600,
    identifier: 'devtools',
    maximizable: false,
    minWidth: 400,
    parentIdentifier: 'app',
    path: '/desktop/devtools',
    titleBarStyle: 'hiddenInset',
    width: 1000,
  },
  processExplorer: {
    autoHideMenuBar: true,
    height: 560,
    identifier: 'processExplorer',
    minHeight: 320,
    minWidth: 560,
    path: '/popup/processes',
    titleBarStyle: 'hidden',
    width: 840,
  },
} satisfies Record<string, BrowserWindowOpts>;

// Window templates for multi-instance windows
export interface WindowTemplate {
  allowMultipleInstances: boolean;
  autoHideMenuBar?: boolean;
  baseIdentifier: string;
  basePath: string;
  devTools?: boolean;
  height?: number;
  keepAlive?: boolean;
  minWidth?: number;
  parentIdentifier?: string;
  showOnInit?: boolean;
  title?: string;
  titleBarStyle?: 'hidden' | 'default' | 'hiddenInset' | 'customButtonsOnHover';
  // Note: vibrancy / visualEffectState / transparent are intentionally omitted.
  // Platform visual effects are managed exclusively by WindowThemeManager.
  width?: number;
}

export const windowTemplates = {
  chatSingle: {
    allowMultipleInstances: true,
    autoHideMenuBar: true,
    baseIdentifier: 'chatSingle',
    basePath: '/agent',
    height: 600,
    keepAlive: false, // Multi-instance windows don't need to stay alive
    minWidth: 400,
    parentIdentifier: 'app',
    titleBarStyle: 'hidden',
    width: 900,
  },
  // Device streaming viewer: one window per session, loads the popup SPA's `/popup/stream`. Not a
  // child of the main window, so it can be arranged and minimized on its own.
  streamViewer: {
    allowMultipleInstances: true,
    autoHideMenuBar: true,
    baseIdentifier: 'streamViewer',
    basePath: '/popup/stream',
    height: 880,
    keepAlive: false,
    minWidth: 360,
    titleBarStyle: 'hidden',
    width: 480,
  },
  // Dedicated single-topic popup window. Loads the popup.html SPA entry
  // (no sidebar / portal), one window per (scope, id) pair.
  topicPopup: {
    allowMultipleInstances: true,
    autoHideMenuBar: true,
    baseIdentifier: 'topicPopup',
    basePath: '/popup',
    height: 720,
    keepAlive: false,
    minWidth: 480,
    parentIdentifier: 'app',
    titleBarStyle: 'hidden',
    width: 900,
  },
} satisfies Record<string, WindowTemplate>;

export type AppBrowsersIdentifiers = keyof typeof appBrowsers;
export type WindowTemplateIdentifiers = keyof typeof windowTemplates;
