import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import type { MessagePortMain } from 'electron';

import type { HostHandle } from './sessionManager';

interface ViewerPage {
  readonly id: number;
  once: (event: 'destroyed', listener: () => void) => unknown;
  postMessage: (channel: string, message: unknown, transfer: MessagePortMain[]) => void;
}

interface PortalViewersOptions {
  closeSession: (sessionId: string) => void;
  createChannel: () => { port1: MessagePortMain; port2: MessagePortMain };
  /** `start` runs once the host holds the page's port. */
  openSession: (
    deviceId: string | undefined,
    relayOnly: boolean | undefined,
  ) => {
    host: Pick<HostHandle, 'send'>;
    sessionId: string;
    start?: () => void;
  };
}

/**
 * Sessions viewed inside an app page (the Portal) rather than in a viewer window: one per page,
 * joined to it over a MessagePort its preload hands to the viewer, and ended with the page.
 */
export class PortalViewers {
  private readonly sessionByPage = new Map<number, string>();
  private readonly watchedPages = new Set<number>();

  constructor(private readonly options: PortalViewersOptions) {}

  open(page: ViewerPage, deviceId: string | undefined, relayOnly?: boolean) {
    this.endPageSession(page.id);
    const { host, sessionId, start } = this.options.openSession(deviceId, relayOnly);
    const { port1, port2 } = this.options.createChannel();
    host.send({ type: 'attach-viewer' }, [port1]);
    start?.();
    page.postMessage(STREAM_VIEWER_PORT_CHANNEL, null, [port2]);
    this.sessionByPage.set(page.id, sessionId);
    if (!this.watchedPages.has(page.id)) {
      this.watchedPages.add(page.id);
      page.once('destroyed', () => {
        this.watchedPages.delete(page.id);
        this.endPageSession(page.id);
      });
    }
    return { sessionId };
  }

  close(page: Pick<ViewerPage, 'id'>, sessionId: string) {
    if (this.sessionByPage.get(page.id) !== sessionId) return;
    this.endPageSession(page.id);
  }

  private endPageSession(pageId: number) {
    const sessionId = this.sessionByPage.get(pageId);
    if (!sessionId) return;
    this.sessionByPage.delete(pageId);
    this.options.closeSession(sessionId);
  }
}
