import path from 'node:path';

import { BrowserWindow, MessageChannelMain, utilityProcess } from 'electron';

import { mainDir, preloadDir } from '@/const/dir';
import { createLogger } from '@/utils/logger';
import { STREAM_VIEWER_PORT_CHANNEL } from '~common/streaming/viewerPort';

import type { HostCommand } from './hostCommands';

const logger = createLogger('streaming:loopbackViewer');

/**
 * Opens the M0 harness: a stream host utility process running publisher and viewer for one
 * Simulator over localhost, and a viewer window fed by it through a MessagePort.
 */
export const openLoopbackViewer = async (options: {
  buildRendererUrl: (path: string) => Promise<string>;
  probe?: boolean;
  udid: string;
}) => {
  const host = utilityProcess.fork(path.join(mainDir, '../streamHost/streamHost.js'), [], {
    serviceName: 'LobeHub Stream Host',
    stdio: 'inherit',
  });
  const send = (command: HostCommand, transfer?: Electron.MessagePortMain[]) =>
    host.postMessage(command, transfer);
  const { port1, port2 } = new MessageChannelMain();
  send({ type: 'attach-viewer' }, [port1]);
  send({ type: 'start-loopback', udid: options.udid });
  host.once('exit', (code) => logger.info(`stream host exited with ${code}`));

  const window = new BrowserWindow({
    height: 920,
    title: `Stream ${options.udid}`,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      preload: `${preloadDir}/index.js`,
      sandbox: false,
    },
    width: 440,
  });
  window.on('closed', () => send({ type: 'stop' }));
  window.webContents.once('did-finish-load', () => {
    window.webContents.postMessage(STREAM_VIEWER_PORT_CHANNEL, null, [port2]);
  });
  await window.loadURL(
    await options.buildRendererUrl(`/stream-viewer${options.probe ? '?probe=1' : ''}`),
  );
  return window;
};
