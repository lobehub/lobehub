import type { MessagePortMain } from 'electron';

import { STREAM_PROTOCOL_VERSION } from '~common/streaming/protocol';
import type { HostToViewerMessage, ViewerToHostMessage } from '~common/streaming/viewerPort';

import type { IceServerInput } from '../transport/iceServers';
import type { SignalingChannel } from '../transport/signaling';
import { ViewerSession } from '../transport/viewerSession';
import { h264CodecString, toAnnexB } from './annexB';

/**
 * The viewing end inside the stream host: runs the ViewerSession and relays between it and the
 * viewer window's MessagePort. Access units go to the window for decoding; the window's hello,
 * source selection and input go to the publisher; the publisher's control messages come back.
 */
export class ViewerBridge {
  readonly session: ViewerSession;
  private hello?: Extract<ViewerToHostMessage, { type: 'hello' }>;
  private received = 0;

  constructor(
    private readonly port: MessagePortMain,
    options: {
      iceServers: IceServerInput[];
      onPeerState?: (state: string) => void;
      signaling: SignalingChannel;
    },
  ) {
    this.session = new ViewerSession({
      iceServers: options.iceServers,
      onAccessUnit: (unit) => {
        this.received++;
        const sps =
          unit.codec === 'h264' ? unit.paramSets?.find((set) => (set[0] & 0x1f) === 7) : undefined;
        this.post({
          codec: unit.codec,
          codecString: sps ? h264CodecString(sps) : undefined,
          data: toAnnexB(unit.nalUnits),
          key: unit.key,
          receivedWallMs: Date.now(),
          type: 'access-unit',
        });
      },
      onControl: (message) => this.post({ message, type: 'control' }),
      onControlOpen: () => this.sendHello(),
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
      case 'input': {
        this.session.sendInput(message.input);
        break;
      }
      case 'keyframe': {
        this.session.requestKeyframe();
        break;
      }
    }
  }

  /** Sent once both the window has said what it can decode and the control channel is open. */
  private sendHello() {
    if (!this.hello || !this.session.controlOpen) return;
    this.session.sendControl({
      decoders: this.hello.decoders,
      protocol: STREAM_PROTOCOL_VERSION,
      type: 'hello',
      viewerName: this.hello.viewerName,
    });
  }
}
