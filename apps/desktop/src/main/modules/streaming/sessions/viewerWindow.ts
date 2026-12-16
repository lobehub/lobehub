import os from 'node:os';

import { BrowserWindow, MessageChannelMain } from 'electron';

import { preloadDir } from '@/const/dir';
import { STREAM_VIEWER_PORT_CHANNEL } from '~common/streaming/viewerPort';

import type { HostHandle } from './sessionManager';

/**
 * Opens a viewer window and joins it to `host` with a MessagePort: the host gets one end at once,
 * the window gets the other once its page has loaded.
 */
export const openViewerWindow = async (options: {
  buildRendererUrl: (path: string) => Promise<string>;
  host: HostHandle;
  onClosed: () => void;
  /** Runs after the host holds its port end, so a host role started here can reach the window. */
  onPortAttached?: () => void;
  probe?: boolean;
  title: string;
  /** Simulator to select once the publisher lists its sources. */
  udid?: string;
}) => {
  const window = new BrowserWindow({
    height: 920,
    title: options.title,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      preload: `${preloadDir}/index.js`,
      sandbox: false,
    },
    width: 440,
  });
  const { port1, port2 } = new MessageChannelMain();
  options.host.send({ type: 'attach-viewer' }, [port1]);
  options.onPortAttached?.();
  window.on('closed', options.onClosed);
  window.webContents.once('did-finish-load', () => {
    window.webContents.postMessage(STREAM_VIEWER_PORT_CHANNEL, null, [port2]);
  });

  const query = new URLSearchParams({ viewer: os.hostname() });
  if (options.udid) query.set('udid', options.udid);
  if (options.probe) query.set('probe', '1');
  await window.loadURL(await options.buildRendererUrl(`/stream-viewer?${query}`));
  return window;
};
