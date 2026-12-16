import { performance } from 'node:perf_hooks';

import {
  openSimulatorInput,
  openSimulatorStream,
  type SimulatorInput,
  type SimulatorStream,
} from '@lobechat/electron-mac-stream';

import type { ControlMessage, StreamSource } from '~common/streaming/protocol';

import { AimdController } from '../congestion/aimd';
import { listSimulators } from '../sources/simulators';
import type { IceServerInput } from '../transport/iceServers';
import { PublisherSession } from '../transport/publisherSession';
import type { SignalingChannel } from '../transport/signaling';
import { applySimulatorInput } from './simulatorInputBridge';

const SIMULATOR_BITRATE = { initial: 8_000_000, max: 12_000_000, min: 1_000_000 };

export interface PublisherCounters {
  captured: number;
  keyframeRequests: number;
  sent: number;
}

/**
 * The publishing end's application logic on top of the transport: answers the viewer's hello with
 * the sources it can stream, opens the selected Simulator (capture, encoding, input), feeds receiver
 * reports into rate control and keyframe requests into the encoder.
 */
export class PublisherController {
  readonly counters: PublisherCounters = { captured: 0, keyframeRequests: 0, sent: 0 };
  readonly encodeLatencies: number[] = [];

  private readonly session: PublisherSession;
  private readonly aimd = new AimdController(SIMULATOR_BITRATE);
  private decoders = { h264: true, hevc: false };
  private stream?: SimulatorStream;
  private input?: SimulatorInput;
  private size?: { height: number; width: number };

  constructor(
    private readonly options: {
      developerDir: string;
      iceServers: IceServerInput[];
      onPeerState?: (state: string) => void;
      signaling: SignalingChannel;
    },
  ) {
    this.session = new PublisherSession({
      iceServers: options.iceServers,
      onControl: (message) => void this.onControl(message),
      onInput: (message) => this.input && applySimulatorInput(this.input, message),
      onKeyframeRequest: () => {
        this.counters.keyframeRequests++;
        this.stream?.requestKeyframe();
      },
      onStateChange: options.onPeerState,
      onStats: (report) => this.stream?.setBitrate(this.aimd.update(report, performance.now())),
      signaling: options.signaling,
    });
  }

  get bitrate() {
    return this.aimd.current;
  }

  /** Stats from the native encoder, merged into the latency panel. */
  get encoderStats() {
    return this.stream?.stats() ?? { encoderDropped: 0, queueDropped: 0 };
  }

  select(source: StreamSource) {
    this.closeSource();
    if (source.kind === 'display') {
      this.sendError('display_unavailable', 'Streaming the main display is not available yet.');
      return;
    }
    const codec = this.decoders.hevc ? 'h265' : 'h264';
    this.session.useCodec(codec);
    this.size = undefined;
    try {
      this.input = openSimulatorInput(
        { developerDir: this.options.developerDir, udid: source.udid },
        {
          onEvent: (event) => {
            if (event.type === 'hid-error') this.sendError('input_unavailable', event.message);
          },
        },
      );
      this.stream = openSimulatorStream(
        {
          bitrate: this.aimd.current,
          codec: codec === 'h265' ? 'hevc' : 'h264',
          developerDir: this.options.developerDir,
          lowLatency: true,
          udid: source.udid,
        },
        {
          onFrame: (frame) => {
            this.counters.captured++;
            this.encodeLatencies.push((frame.encodedUs - frame.captureUs) / 1000);
            if (this.size?.width !== frame.width || this.size.height !== frame.height) {
              this.size = { height: frame.height, width: frame.width };
              this.session.sendControl({
                codec: codec === 'h265' ? 'hevc' : 'h264',
                ...this.size,
                source,
                type: 'selected',
              });
            }
            if (this.session.sendVideo(frame)) this.counters.sent++;
          },
        },
      );
    } catch (error) {
      this.closeSource();
      this.sendError('source_unavailable', (error as Error).message);
    }
  }

  close() {
    this.closeSource();
    this.session.close();
  }

  private async onControl(message: ControlMessage) {
    if (message.type === 'hello') {
      this.decoders = message.decoders;
      this.session.sendControl({
        display: { available: false, reason: 'Streaming the main display is not available yet.' },
        simulators: await listSimulators().catch(() => []),
        type: 'sources',
      });
    } else if (message.type === 'select') {
      this.select(message.source);
    }
  }

  private sendError(code: string, message: string) {
    this.session.sendControl({ code, message, type: 'error' });
  }

  private closeSource() {
    this.stream?.close();
    this.input?.close();
    this.stream = undefined;
    this.input = undefined;
  }
}
