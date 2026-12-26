import os from 'node:os';

import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import { MessageChannelMain, screen } from 'electron';

import type { BrowserManager } from '@/core/browser/BrowserManager';

import type { HostHandle } from './sessionManager';
import type { ViewerKeyboard } from './viewerKeyboard';
import { fitViewerBounds } from './viewerWindowFit';

export type ViewerWindowOpener = Pick<BrowserManager, 'createMultiInstanceWindow'>;

type SourceSize = { height: number; width: number };

const viewerFitters = new Map<number, (source: SourceSize, chromeHeight: number) => void>();

/**
 * Resizes the viewer window whose page is `webContentsId` to show a source of `source` pixels
 * whole, on source changes and when the viewer asks to fit again.
 */
export const fitViewerWindow = (webContentsId: number, source: SourceSize, chromeHeight: number) =>
  viewerFitters.get(webContentsId)?.(source, chromeHeight);

/**
 * Opens a viewer window (the `/stream` entry) and joins it to `host` with a
 * MessagePort: the host gets one end at once, the window's preload the other once the page has
 * loaded, and keeps it until the page asks.
 */
export const openViewerWindow = (options: {
  browsers: ViewerWindowOpener;
  deviceId?: string;
  host: HostHandle;
  /** Hands every key to the stream while the window is focused and its peer is connected. */
  keyboard?: ViewerKeyboard;
  onClosed: () => void;
  /** Runs after the host holds its port end, so a host role started here can reach the window. */
  onPortAttached?: () => void;
  probe?: boolean;
  /** The streamed device's name, for the window title. */
  title: string;
  /** Simulator to select once the publisher lists its sources. */
  udid?: string;
}) => {
  const { port1, port2 } = new MessageChannelMain();
  options.host.send({ type: 'attach-viewer' }, [port1]);
  options.onPortAttached?.();

  const query = new URLSearchParams({ name: options.title, viewer: os.hostname() });
  if (options.deviceId) query.set('device', options.deviceId);
  if (options.udid) query.set('udid', options.udid);
  if (options.probe) query.set('probe', '1');
  const { browser } = options.browsers.createMultiInstanceWindow(
    'streamViewer',
    `/stream?${query}`,
  );
  const window = browser.browserWindow;
  const contentsId = window.webContents.id;
  const [defaultMinWidth, minHeight] = window.getMinimumSize();
  viewerFitters.set(contentsId, (source, chromeHeight) => {
    if (window.isDestroyed()) return;
    // Only the picture scales when dragging. The title bar keeps its logical height.
    window.setAspectRatio(source.width / source.height, { height: chromeHeight, width: 0 });
    if (window.isFullScreen() || window.isMaximized()) return;

    const current = window.getBounds();
    const { scaleFactor, workArea } = screen.getDisplayMatching(current);
    const bounds = fitViewerBounds({ chromeHeight, current, scaleFactor, source, workArea });
    // A tall source can fit the screen only below the usual toolbar minimum.
    window.setMinimumSize(Math.min(defaultMinWidth, bounds.width), minHeight);
    window.setBounds(bounds);
  });
  const windowId = window.id;
  const { keyboard } = options;
  if (keyboard) {
    window.on('focus', () => keyboard.focus(windowId));
    window.on('blur', () => keyboard.blur(windowId));
    // `disconnected` is ICE retrying: the stream comes back, so the keys stay with it meanwhile.
    options.host.onEvent((event) => {
      if (event.type === 'exited') keyboard.setStreaming(windowId, false);
      else if (event.type === 'peer-state' && event.state !== 'disconnected')
        keyboard.setStreaming(windowId, event.state === 'connected');
    });
  }
  window.once('closed', () => {
    keyboard?.close(windowId);
    viewerFitters.delete(contentsId);
    options.onClosed();
  });
  window.webContents.once('did-finish-load', () => {
    window.webContents.postMessage(STREAM_VIEWER_PORT_CHANNEL, null, [port2]);
  });
  browser.show();
  if (keyboard && window.isFocused()) keyboard.focus(windowId);
  return window;
};
