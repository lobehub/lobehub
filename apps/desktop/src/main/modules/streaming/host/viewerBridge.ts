import type {
  HostToViewerMessage,
  ViewerToHostMessage,
} from '@lobechat/electron-client-ipc/streaming';
import { STREAM_PROTOCOL_VERSION } from '@lobechat/electron-client-ipc/streaming';
import { readPasteboard } from '@lobechat/electron-mac-stream';
import type { MessagePortMain } from 'electron';

import { macSyncPasteboard } from '../clipboard/backends';
import { ClipboardClient } from '../clipboard/endpoints';
import { PasteHold } from '../clipboard/pasteHold';
import { ViewerClipboardSync } from '../clipboard/sync';
import { FileSender } from '../files/sender';
import type { IceServerInput } from '../transport/iceServers';
import type { SignalingChannel } from '../transport/signaling';
import { ViewerSession } from '../transport/viewerSession';
import { codecStringOf, ownBuffer, toAnnexB } from './annexB';
import { codeConfirmation } from './codeConfirmed';

/**
 * The viewing end inside the stream host: runs the ViewerSession and relays between it and the
 * viewer window's MessagePort. Access units go to the window for decoding; the window's hello,
 * source selection and input go to the publisher; the publisher's control messages come back.
 */
export class ViewerBridge {
  readonly session: ViewerSession;
  private hello?: Extract<ViewerToHostMessage, { type: 'hello' }>;
  private quality?: Extract<ViewerToHostMessage, { type: 'quality' }>;
  private received = 0;
  /** The last keyframe's parameter sets, to tell the window when a new stream starts. */
  private lastParamSets?: string;
  private readonly clipboard = new ClipboardClient({
    onSynced: (content, visit) => this.clipboardSync.receive(content, visit),
    send: (wire) => this.session.sendClipboard(wire),
  });

  private readonly clipboardSync = new ViewerClipboardSync({
    client: this.clipboard,
    onFailed: (reason, message) => {
      if (!this.closed) this.post({ action: 'sync-failed', message, reason, type: 'clipboard' });
    },
    pasteboard: macSyncPasteboard,
    readForPaste: () => {
      const content = readPasteboard();
      return content ? { bytes: content.data, mime: content.mime } : undefined;
    },
  });

  private readonly input = new PasteHold({
    delivery: () => this.clipboardSync.delivery,
    onPasteBusy: () => {
      if (!this.closed)
        this.post({
          action: 'sync-failed',
          message: 'A paste is still pending. Try again once it finishes.',
          reason: 'failed',
          type: 'clipboard',
        });
    },
    onPasteTimeout: () => {
      if (!this.closed)
        this.post({
          action: 'sync-failed',
          message: 'The streamed Mac did not confirm the clipboard in time. Paste was cancelled.',
          reason: 'failed',
          type: 'clipboard',
        });
    },
    preparePaste: () => this.clipboardSync.preparePaste(),
    send: (input) => this.session.sendInput(input),
  });

  private closed = false;
  /** Presented in the hello; the main process hands it over once the publisher proved who it is. */
  private unattendedCredential?: string;

  private readonly codeConfirmed = codeConfirmation();

  private readonly files = new FileSender({
    available: () => this.session.filesOpen,
    onUpdate: (update) => this.post({ type: 'file', update }),
    send: (wire) => this.session.sendFiles(wire),
  });

  constructor(
    private readonly port: MessagePortMain,
    private readonly options: {
      /** Asks the publisher to compare digits: trusting its changed key again. */
      confirmCode?: boolean;
      iceServers: IceServerInput[];
      /**
       * The person at the publisher allowed this session right after comparing the six digits (a
       * session trusting a changed key again keeps that key then).
       */
      onCodeConfirmed?: () => void;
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
        else {
          if (message.type === 'consent' && this.codeConfirmed(message.state))
            options.onCodeConfirmed?.();
          // A PC pastes with Ctrl+V: the paste hold waits for the clipboard behind that instead.
          if (message.type === 'sources') this.input.setRemotePlatform(message.platform);
          this.post({ message, type: 'control' });
        }
      },
      onControlOpen: () => this.sendHello(),
      onFiles: (raw) => this.files.onMessage(raw),
      onStateChange: options.onPeerState,
      signaling: options.signaling,
    });
    port.on('message', (event) => this.onWindowMessage(event.data as ViewerToHostMessage));
  }

  /**
   * The credential to present. It arrives with the checked offer, so before the control channel
   * opens and the hello goes out.
   */
  setUnattendedCredential(credential: string) {
    this.unattendedCredential = credential;
  }

  get receivedUnits() {
    return this.received;
  }

  post(message: HostToViewerMessage) {
    this.port.postMessage(message);
  }

  close() {
    this.closed = true;
    this.input.close();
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
      case 'clipboard-sync': {
        this.clipboardSync.setActive(message.active);
        break;
      }
      case 'file-send': {
        this.files.add(message.id, message.path, message.batch);
        break;
      }
      case 'drop-hover': {
        this.session.sendControl({ type: 'drop-hover', x: message.x, y: message.y });
        break;
      }
      case 'file-place': {
        this.files.place(message.batch, { x: message.x, y: message.y });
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
        this.input.push(message.input);
        break;
      }
      case 'keyframe': {
        this.session.requestKeyframe();
        break;
      }
      case 'quality': {
        this.quality = message;
        this.session.sendControl(message);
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
      ...(this.options.confirmCode && { confirmCode: true }),
      decoders: this.hello.decoders,
      protocol: STREAM_PROTOCOL_VERSION,
      ...(this.hello.purpose && { purpose: this.hello.purpose }),
      type: 'hello',
      viewerName: this.hello.viewerName,
      viewport: this.hello.viewport,
      unattendedCredential: this.unattendedCredential ?? this.options.unattendedCredential,
    });
    // Usually chosen before the channel opened, and ahead of the source the viewer picks next.
    if (this.quality) this.session.sendControl(this.quality);
  }
}
