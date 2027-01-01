import type {
  HostToViewerMessage,
  ViewerToHostMessage,
} from '@lobechat/electron-client-ipc/streaming';
import type { MessagePortMain } from 'electron';

import type { HostHandle } from './sessionTypes';

/** How long a pairing may take before it is given up: connecting, then the person there deciding. */
export const PAIR_TIMEOUT_MS = 75_000;

/**
 * Where a pairing this device asked for is: `code` shows the six digits the other end compares;
 * `failed` says why (`denied`, `pair_unsupported` for an older LobeHub, `cancelled`, `timeout`,
 * or the session's own end reason such as `target_offline`).
 */
export type PairStage =
  | { stage: 'connecting' }
  | { code: string; stage: 'code' }
  | { stage: 'paired' }
  | { reason: string; stage: 'failed' };

export interface PairChange {
  deviceId: string;
  sessionId: string;
  stage: PairStage;
}

/** The end of the viewer port the main process keeps in place of a viewer window. */
export type PairPort = Pick<MessagePortMain, 'close' | 'postMessage' | 'start'> & {
  on: (event: 'message', listener: (event: { data: unknown }) => void) => void;
};

export interface PairSessionsDeps {
  close: (sessionId: string, reason: string) => void;
  createChannel: () => { hostPort: MessagePortMain; port: PairPort };
  onChange: (change: PairChange) => void;
  /** Opens a viewer session that says it only pairs; `sessionId` answers an invite. */
  open: (
    deviceId: string,
    options: { sessionId?: string },
  ) => { host: HostHandle; sessionId: string };
  viewerName: () => string;
}

interface Pairing {
  deviceId: string;
  port: PairPort;
  stage: PairStage;
  timer: NodeJS.Timeout;
}

/**
 * Viewer role: pairs this device with another, so it may view that computer later with nobody
 * there. A viewer session without a window: the main process holds the port a window would, says
 * hello with `purpose: 'pair'`, shows the digits, and is done once the credential the other end
 * issued is kept (the session manager keeps it, and the key as compared). An end that lists its
 * sources, or does not sign, predates pairing.
 */
export class PairSessions {
  private readonly pairings = new Map<string, Pairing>();

  constructor(private readonly deps: PairSessionsDeps) {}

  start(deviceId: string, options: { sessionId?: string } = {}): { sessionId: string } {
    const { host, sessionId } = this.deps.open(deviceId, options);
    const { hostPort, port } = this.deps.createChannel();
    const pairing: Pairing = {
      deviceId,
      port,
      stage: { stage: 'connecting' },
      timer: setTimeout(() => this.fail(sessionId, 'timeout', true), PAIR_TIMEOUT_MS),
    };
    this.pairings.set(sessionId, pairing);
    host.send({ type: 'attach-viewer' }, [hostPort]);
    port.on('message', (event) => this.onMessage(sessionId, event.data as HostToViewerMessage));
    port.start();
    const hello: ViewerToHostMessage = {
      decoders: { h264: false, hevc: false },
      purpose: 'pair',
      type: 'hello',
      viewerName: this.deps.viewerName(),
      viewport: { height: 1, width: 1 },
    };
    port.postMessage(hello);
    this.report(sessionId, pairing);
    return { sessionId };
  }

  /** The session manager kept the credential this pairing's other end issued. */
  credentialKept(sessionId: string) {
    this.finish(sessionId, { stage: 'paired' }, 'paired');
  }

  cancel(sessionId: string) {
    this.fail(sessionId, 'cancelled', true);
  }

  /** Whether `sessionId` is a pairing still going on. */
  has(sessionId: string) {
    return this.pairings.has(sessionId);
  }

  private onMessage(sessionId: string, message: HostToViewerMessage) {
    const pairing = this.pairings.get(sessionId);
    if (!pairing) return;
    switch (message.type) {
      case 'identity': {
        if (message.identity.status === 'unsigned')
          return this.fail(sessionId, 'pair_unsupported', true);
        const code = message.identity.pairingCode;
        if (code && (pairing.stage.stage !== 'code' || pairing.stage.code !== code)) {
          pairing.stage = { code, stage: 'code' };
          this.report(sessionId, pairing);
        }
        return;
      }
      case 'control': {
        const control = message.message;
        // Answering a hello with the sources is what a LobeHub from before pairing does.
        if (control.type === 'sources') return this.fail(sessionId, 'pair_unsupported', true);
        if (control.type === 'consent' && control.state === 'denied')
          return this.fail(sessionId, 'denied', true);
        return;
      }
      case 'ended': {
        this.fail(sessionId, message.reason, false);
        return;
      }
    }
  }

  private fail(sessionId: string, reason: string, closeSession: boolean) {
    this.finish(
      sessionId,
      { reason, stage: 'failed' },
      closeSession ? (reason === 'cancelled' ? 'pair_cancelled' : reason) : undefined,
    );
  }

  private finish(sessionId: string, stage: PairStage, closeReason: string | undefined) {
    const pairing = this.pairings.get(sessionId);
    if (!pairing) return;
    this.pairings.delete(sessionId);
    clearTimeout(pairing.timer);
    pairing.stage = stage;
    pairing.port.close();
    if (closeReason) this.deps.close(sessionId, closeReason);
    this.report(sessionId, pairing);
  }

  private report(sessionId: string, pairing: Pairing) {
    this.deps.onChange({ deviceId: pairing.deviceId, sessionId, stage: pairing.stage });
  }
}
