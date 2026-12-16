import { openViewerWindow } from '../sessions/viewerWindow';
import { forkStreamHost } from './hostProcess';

/**
 * Opens the M0 harness: a stream host utility process running publisher and viewer for one
 * Simulator over localhost, and a viewer window fed by it through a MessagePort.
 */
export const openLoopbackViewer = async (options: {
  buildRendererUrl: (path: string) => Promise<string>;
  probe?: boolean;
  udid: string;
}) => {
  const host = forkStreamHost();
  return openViewerWindow({
    buildRendererUrl: options.buildRendererUrl,
    host,
    onClosed: () => host.send({ type: 'stop' }),
    onPortAttached: () => host.send({ type: 'start-loopback' }),
    probe: options.probe,
    title: `Stream ${options.udid}`,
    udid: options.udid,
  });
};
