import path from 'node:path';

import { app, BrowserWindow, nativeTheme } from 'electron';

import { resourcesDir } from '@/const/dir';

import type { ConsentChoice } from '../consent/desktopConsent';
import type { ConsentWindowContent } from './consentContent';

const WIDTH = 360;
const TITLE_PREFIX = 'lobehub-consent:';
const CHOICES = new Set<ConsentChoice>(['allow', 'always', 'deny']);

/**
 * LobeHub's own consent window (Windows, or a Mac without its streaming helper): one frameless,
 * always-on-top window over whatever is in front (on every Space), drawn by resources/consent.html
 * from `content`; its corners and shadow are the system's. Resolves with the answer, or
 * nothing when it was closed; aborting `signal` closes it. The page has no preload and no Node: it
 * reports its height and the answer through its title, and cannot navigate or open windows.
 */
export const showConsentWindow = (
  content: ConsentWindowContent,
  signal: AbortSignal,
): Promise<ConsentChoice | undefined> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve(undefined);
    const mac = process.platform === 'darwin';
    const win = new BrowserWindow({
      alwaysOnTop: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1a1a' : '#ffffff',
      frame: false,
      fullscreenable: false,
      height: 520,
      maximizable: false,
      minimizable: false,
      resizable: false,
      show: false,
      skipTaskbar: false,
      roundedCorners: true,
      title: content.windowTitle,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      width: WIDTH,
    });
    let settled = false;
    const finish = (choice: ConsentChoice | undefined) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (!win.isDestroyed()) win.destroy();
      resolve(choice);
    };
    const onAbort = () => finish(undefined);
    signal.addEventListener('abort', onAbort);

    // Windows (Electron 44): 'floating', the default, leaves the window below others; 'screen-saver'
    // keeps it above everything there, full-screen apps included (measured on Windows 11).
    const level = process.platform === 'win32' ? 'screen-saver' : 'floating';
    win.setAlwaysOnTop(true, level);
    if (mac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => finish(undefined));
    win.on('page-title-updated', (event, title) => {
      event.preventDefault();
      if (!title.startsWith(TITLE_PREFIX)) return;
      const [kind, value] = title.slice(TITLE_PREFIX.length).split(':');
      if (kind === 'size') {
        const height = Number(value);
        if (Number.isFinite(height) && height > 0) win.setContentSize(WIDTH, Math.ceil(height));
        if (!win.isVisible()) {
          win.center();
          win.show();
          win.setAlwaysOnTop(true, level);
          win.moveTop();
          if (mac) app.focus({ steal: true });
          win.focus();
        }
      } else if (kind === 'choice') {
        finish(CHOICES.has(value as ConsentChoice) ? (value as ConsentChoice) : 'deny');
      }
    });
    win
      .loadFile(path.join(resourcesDir, 'consent.html'), {
        hash: encodeURIComponent(JSON.stringify(content)),
      })
      .catch(() => finish(undefined));
  });
