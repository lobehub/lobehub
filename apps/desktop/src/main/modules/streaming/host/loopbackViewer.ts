import type { ViewerKeyboard } from '../sessions/viewerKeyboard';
import { openViewerWindow, type ViewerWindowOpener } from '../sessions/viewerWindow';
import { forkStreamHost } from './hostProcess';

/**
 * Opens the M0 harness: a stream host utility process running publisher and viewer for one
 * Simulator over localhost, and a viewer window fed by it through a MessagePort.
 */
export const openLoopbackViewer = (options: {
  browsers: ViewerWindowOpener;
  keyboard?: ViewerKeyboard;
  probe?: boolean;
  udid: string;
}) => {
  const host = forkStreamHost();
  return openViewerWindow({
    browsers: options.browsers,
    host,
    keyboard: options.keyboard,
    onClosed: () => host.send({ type: 'stop' }),
    onPortAttached: () => host.send({ type: 'start-loopback' }),
    probe: options.probe,
    title: `Stream ${options.udid}`,
    udid: options.udid,
  });
};
