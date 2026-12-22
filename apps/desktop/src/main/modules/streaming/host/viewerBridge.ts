import type {
  HostToViewerMessage,
  ViewerToHostMessage,
} from '@lobechat/electron-client-ipc/streaming';
import { STREAM_PROTOCOL_VERSION } from '@lobechat/electron-client-ipc/streaming';
import type { MessagePortMain } from 'electron';

import { ClipboardClient } from '../clipboard/endpoints';
import { FileSender } from '../files/sender';
import type { IceServerInput } from '../transport/iceServers';
import type { SignalingChannel } from '../transport/signaling';
import { ViewerSession } from '../transport/viewerSession';
import { codecStringOf, ownBuffer, toAnnexB } from './annexB';

/**
 * The viewing end inside the stream host: runs the ViewerSession and relays between it and the
 * viewer window's MessagePort. Access units go to the window for decoding; the window's hello,
 * source selection and input go to the publisher; the publisher's control messages come back.
 */
export class ViewerBridge {
  readonly session: ViewerSession;
  private hello?: Extract<ViewerToHostMessage, { type: 'hello' }>;
  private received = 0;
  /** The last keyframe's parameter sets, to tell the window when a new stream starts. */
  private lastParamSets?: string;
  private readonly clipboard = new ClipboardClient({
    send: (wire) => this.session.sendClipboard(wire),
  });

  private readonly files = new FileSender({
    available: () => this.session.filesOpen,
    onUpdate: (update) => this.post({ type: 'file', update }),
    send: (wire) => this.session.sendFiles(wire),
  });

  constructor(
    private readonly port: MessagePortMain,
    private readonly options: {
      iceServers: IceServerInput[];
      onPeerState?: (state: string) => void;
      /** The publisher allowed this device unattended desktop access; keep this credential. */
      onUnattendedCredential?: (credential: string) => void;
      signaling: SignalingChannel;
      /** Presented in the hello, so an allowed viewer skips the consent dialog. */
      unattendedCredential?: string;
    },
  ) {
    this.session = new ViewerSession({
      iceServers: options.iceServers,
      onAccessUnit: (unit) => {
        this.received++;
        const paramSets = unit.paramSets && Buffer.concat(unit.paramSets).toString('base64');
        const paramSetsChanged = paramSets !== undefined && paramSets !== this.lastParamSets;
        if (paramSetsChanged) this.lastParamSets = paramSets;
        this.post({
          codec: unit.codec,
          codecString: unit.paramSets && codecStringOf(unit.codec, unit.paramSets),
          data: toAnnexB(unit.nalUnits),
          key: unit.key,
          paramSetsChanged,
          receivedWallMs: Date.now(),
          type: 'access-unit',
        });
      },
      onAudio: (packet) => this.post({ data: ownBuffer(packet.data), type: 'audio' }),
      onClipboard: (raw) => this.clipboard.onMessage(raw),
      onControl: (message) => {
        // Kept by the main process, never shown to the page.
        if (message.type === 'unattended-credential')
          options.onUnattendedCredential?.(message.credential);
        else this.post({ message, type: 'control' });
      },
      onControlOpen: () => this.sendHello(),
      onFiles: (raw) => this.files.onMessage(raw),
      onStateChange: options.onPeerState,
      signaling: options.signaling,
    });
    port.on('message', (event) => this.onWindowMessage(event.data as ViewerToHostMessage));
  }

  get receivedUnits() {
    return this.received;
  }

  post(message: HostToViewerMessage) {
    this.port.postMessage(message);
  }

  close() {
    this.clipboard.close();
    this.files.close();
    this.session.close();
  }

  private onWindowMessage(message: ViewerToHostMessage) {
    switch (message.type) {
      case 'hello': {
        this.hello = message;
        this.sendHello();
        break;
      }
      case 'select': {
        this.session.sendControl({ source: message.source, type: 'select' });
        break;
      }
      case 'list-windows': {
        this.session.sendControl({ type: 'list-windows' });
        break;
      }
      case 'audio': {
        this.session.sendControl({ enabled: message.enabled, type: 'audio' });
        break;
      }
      case 'clipboard-send': {
        this.clipboard.put({ bytes: new Uint8Array(message.data), mime: message.mime }).then(
          () => this.post({ action: 'sent', type: 'clipboard' }),
          (error: Error) =>
            this.post({ action: 'failed', message: error.message, type: 'clipboard' }),
        );
        break;
      }
      case 'clipboard-fetch': {
        this.clipboard.get().then(
          (content) =>
            this.post({
              action: 'fetched',
              content: content && { data: ownBuffer(content.bytes), mime: content.mime },
              type: 'clipboard',
            }),
          (error: Error) =>
            this.post({ action: 'failed', message: error.message, type: 'clipboard' }),
        );
        break;
      }
      case 'file-send': {
        this.files.add(message.id, message.path);
        break;
      }
      case 'file-cancel': {
        this.files.cancel(message.id);
        break;
      }
      case 'file-reveal': {
        this.files.reveal(message.id);
        break;
      }
      case 'input': {
        this.session.sendInput(message.input);
        break;
      }
      case 'keyframe': {
        this.session.requestKeyframe();
        break;
      }
      case 'hinge': {
        this.session.sendControl({ angle: message.angle, type: 'hinge' });
        break;
      }
      case 'unlock': {
        this.session.sendControl({ password: message.password, type: 'unlock' });
        break;
      }
    }
  }

  /** Sent once both the window has said what it can decode and the control channel is open. */
  private sendHello() {
    if (!this.hello || !this.session.controlOpen) return;
    this.session.sendControl({
      android: true,
      decoders: this.hello.decoders,
      protocol: STREAM_PROTOCOL_VERSION,
      type: 'hello',
      viewerName: this.hello.viewerName,
      viewport: this.hello.viewport,
      unattendedCredential: this.options.unattendedCredential,
    });
  }
}
