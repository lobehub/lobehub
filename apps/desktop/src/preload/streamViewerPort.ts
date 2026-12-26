import {
  STREAM_VIEWER_PORT_CHANNEL,
  STREAM_VIEWER_PORT_REQUEST,
} from '@lobechat/electron-client-ipc/streaming';

interface PortSource {
  on: (channel: string, listener: (event: { ports: MessagePort[] }) => void) => unknown;
}

interface PageWindow {
  addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
  postMessage: (message: unknown, targetOrigin: string, transfer?: Transferable[]) => void;
}

/**
 * The stream viewer's MessagePort to its host process arrives here in the isolated world, while
 * the page that decodes and sends input may not have loaded its viewer yet. The port is kept until
 * the page asks for it, and handed over once: whichever of the two comes second triggers it.
 */
export const handOverStreamViewerPort = (source: PortSource, page: PageWindow) => {
  let port: MessagePort | undefined;
  let requested = false;

  const handOver = () => {
    if (!port || !requested) return;
    page.postMessage(STREAM_VIEWER_PORT_CHANNEL, '*', [port]);
    port = undefined;
    requested = false;
  };

  source.on(STREAM_VIEWER_PORT_CHANNEL, (event) => {
    port = event.ports[0];
    handOver();
  });
  page.addEventListener('message', (event) => {
    if (event.source !== page || event.data !== STREAM_VIEWER_PORT_REQUEST) return;
    requested = true;
    handOver();
  });
};
