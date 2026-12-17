import os from 'node:os';

import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import { MessageChannelMain } from 'electron';

import type { BrowserManager } from '@/core/browser/BrowserManager';

import type { HostHandle } from './sessionManager';

export type ViewerWindowOpener = Pick<BrowserManager, 'createMultiInstanceWindow'>;

/**
 * Opens a viewer window (the popup SPA's `/popup/stream` page) and joins it to `host` with a
 * MessagePort: the host gets one end at once, the window's preload the other once the page has
 * loaded, and keeps it until the page asks.
 */
export const openViewerWindow = (options: {
  browsers: ViewerWindowOpener;
  host: HostHandle;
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
  if (options.udid) query.set('udid', options.udid);
  if (options.probe) query.set('probe', '1');
  const { browser } = options.browsers.createMultiInstanceWindow(
    'streamViewer',
    `/popup/stream?${query}`,
  );
  const window = browser.browserWindow;
  window.once('closed', options.onClosed);
  window.webContents.once('did-finish-load', () => {
    window.webContents.postMessage(STREAM_VIEWER_PORT_CHANNEL, null, [port2]);
  });
  browser.show();
  return window;
};
