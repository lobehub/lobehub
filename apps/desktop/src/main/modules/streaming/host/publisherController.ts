import { performance } from 'node:perf_hooks';

import {
  openSimulatorInput,
  openSimulatorStream,
  type SimulatorInput,
  type SimulatorStream,
} from '@lobechat/electron-mac-stream';

import type { ControlMessage, StreamSource } from '~common/streaming/protocol';

import { AimdController } from '../congestion/aimd';
import { bootSimulator, listSimulators } from '../sources/simulators';
import { type ActiveSource, SourceManager } from '../sources/sourceManager';
import type { IceServerInput } from '../transport/iceServers';
import { PublisherSession } from '../transport/publisherSession';
import type { SignalingChannel } from '../transport/signaling';
import { applySimulatorInput } from './simulatorInputBridge';

const SIMULATOR_BITRATE = { initial: 8_000_000, max: 12_000_000, min: 1_000_000 };
const DISPLAY_UNAVAILABLE = 'Streaming the main display is not available yet.';

export interface PublisherCounters {
  captured: number;
  keyframeRequests: number;
  sent: number;
}

/**
 * The publishing end's application logic on top of the transport: answers the viewer's hello with
 * the sources it can stream, opens the selected Simulator (capture, encoding, input) through the
 * source manager, feeds receiver reports into rate control and keyframe requests into the encoder.
 */
export class PublisherController {
  readonly counters: PublisherCounters = { captured: 0, keyframeRequests: 0, sent: 0 };
  readonly encodeLatencies: number[] = [];

  private readonly session: PublisherSession;
  private readonly sources: SourceManager;
  private readonly aimd = new AimdController(SIMULATOR_BITRATE);
  private decoders = { h264: true, hevc: false };
  private stream?: SimulatorStream;
  private input?: SimulatorInput;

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
      onControl: (message) => this.onControl(message),
      onInput: (message) => this.input && applySimulatorInput(this.input, message),
      onKeyframeRequest: () => {
        this.counters.keyframeRequests++;
        this.stream?.requestKeyframe();
      },
      onStateChange: options.onPeerState,
      onStats: (report) => this.stream?.setBitrate(this.aimd.update(report, performance.now())),
      signaling: options.signaling,
    });
    this.sources = new SourceManager({
      boot: bootSimulator,
      display: () => ({ available: false, reason: DISPLAY_UNAVAILABLE }),
      listSimulators,
      open: (source) => this.open(source),
      sendControl: (message) => this.session.sendControl(message),
    });
  }

  get bitrate() {
    return this.aimd.current;
  }

  /** Stats from the native encoder, merged into the latency panel. */
  get encoderStats() {
    return this.stream?.stats() ?? { encoderDropped: 0, queueDropped: 0 };
  }

  close() {
    this.sources.close();
    this.session.close();
  }

  private onControl(message: ControlMessage) {
    if (message.type === 'hello') {
      this.decoders = message.decoders;
      void this.sources.sendSources();
    } else if (message.type === 'select') {
      void this.sources.select(message.source);
    }
  }

  /**
   * Starts capture, encoding and input for `source`. A new encoder session opens with parameter
   * sets and an IDR, and the first frame's `selected` tells the viewer to reconfigure its decoder.
   */
  private open(source: StreamSource): ActiveSource {
    if (source.kind === 'display') throw new Error(DISPLAY_UNAVAILABLE);
    const codec = this.decoders.hevc ? 'hevc' : 'h264';
    this.session.useCodec(codec === 'hevc' ? 'h265' : 'h264');
    let size: { height: number; width: number } | undefined;

    const input = openSimulatorInput(
      { developerDir: this.options.developerDir, udid: source.udid },
      {
        onEvent: (event) => {
          if (event.type === 'hid-error') {
            this.session.sendControl({
              code: 'input_unavailable',
              message: event.message,
              type: 'error',
            });
          }
        },
      },
    );
    let stream: SimulatorStream;
    try {
      stream = openSimulatorStream(
        {
          bitrate: this.aimd.current,
          codec,
          developerDir: this.options.developerDir,
          lowLatency: true,
          udid: source.udid,
        },
        {
          onFrame: (frame) => {
            this.counters.captured++;
            this.encodeLatencies.push((frame.encodedUs - frame.captureUs) / 1000);
            if (size?.width !== frame.width || size.height !== frame.height) {
              size = { height: frame.height, width: frame.width };
              this.session.sendControl({ codec, ...size, source, type: 'selected' });
            }
            if (this.session.sendVideo(frame)) this.counters.sent++;
          },
        },
      );
    } catch (error) {
      input.close();
      throw error;
    }

    this.input = input;
    this.stream = stream;
    return {
      close: () => {
        stream.close();
        input.close();
        if (this.stream === stream) this.stream = undefined;
        if (this.input === input) this.input = undefined;
      },
    };
  }
}
