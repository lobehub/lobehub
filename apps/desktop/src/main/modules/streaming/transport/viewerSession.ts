import { performance } from 'node:perf_hooks';

import {
  type ControlMessage,
  type InputMessage,
  parseControlMessage,
} from '@lobechat/electron-client-ipc/streaming';
import nodeDataChannel, { type DataChannel, type Track } from 'node-datachannel';

import { ReceiveStats } from '../congestion/receiveStats';
import { type AccessUnit, FrameAssembler, type RtpVideoCodec } from '../rtp/frameAssembler';
import { NackTracker } from '../rtp/nackTracker';
import { buildGenericNack, buildPli, isRtcp } from '../rtp/rtcp';
import { parseRtp } from '../rtp/rtp';
import { Unwrapper } from '../rtp/sequence';
import type { IceServerInput } from './iceServers';
import {
  AUDIO_MID,
  type ChannelName,
  CHANNELS,
  createPeer,
  PAYLOAD_TYPES,
  VIDEO_SSRCS,
  VIEWER_SSRC,
} from './peer';
import type { SignalingChannel } from './signaling';

export interface ReceivedAccessUnit extends AccessUnit {
  codec: RtpVideoCodec;
  receivedMs: number;
}

export interface ReceivedAudioPacket {
  /** One Opus packet. */
  data: Uint8Array;
  /** RTP timestamp (48 kHz). */
  timestamp: number;
}

export interface ViewerSessionOptions {
  iceServers: IceServerInput[];
  onAccessUnit: (unit: ReceivedAccessUnit) => void;
  /** Opus packets in sending order; late and duplicate ones are already dropped. */
  onAudio?: (packet: ReceivedAudioPacket) => void;
  /** A message on the clipboard channel (see clipboard/transfer). */
  onClipboard?: (raw: ArrayBuffer | Buffer | string) => void;
  onControl: (message: ControlMessage) => void;
  /** The control channel opened: the first moment a hello can reach the publisher. */
  onControlOpen?: () => void;
  onFiles?: (raw: ArrayBuffer | Buffer | string) => void;
  onStateChange?: (state: string) => void;
  signaling: SignalingChannel;
}

interface VideoStream {
  assembler: FrameAssembler;
  codec: RtpVideoCodec;
  nack: NackTracker;
  ssrc: number;
}

const TICK_MS = 20;
const STATS_INTERVAL_MS = 100;
const PING_INTERVAL_MS = 1000;
const MIN_KEYFRAME_REQUEST_INTERVAL_MS = 250;
const CODEC_BY_PAYLOAD_TYPE = new Map<number, RtpVideoCodec>([
  [PAYLOAD_TYPES.h264, 'h264'],
  [PAYLOAD_TYPES.h265, 'h265'],
]);

/**
 * The receiving end of a stream: reassembles RTP into access units with no jitter buffer, asks for
 * lost packets with NACKs, gives a gap about one RTT before dropping the frame and requesting a
 * keyframe, and reports what it receives so the publisher can adapt its bitrate.
 */
export class ViewerSession {
  /** Latest control-channel round trip, for NACK and frame-drop timing and the latency panel. */
  rttMs = 50;

  private readonly peer;
  private readonly channels = new Map<ChannelName, DataChannel>();
  private readonly streams = new Map<number, VideoStream>();
  private readonly stats = new ReceiveStats();
  private readonly timers: NodeJS.Timeout[] = [];
  private track?: Track;
  /**
   * Held only to keep it alive: a Track nothing references is garbage collected, and its message
   * callback with it, so audio silently stopped arriving once the host had run for a while.
   */
  private audioTrack?: Track;
  /** The SSRC video last arrived on; a keyframe request names it. */
  private lastVideoSsrc?: number;
  private readonly audioSequence = new Unwrapper(16);
  private lastAudioSequence = -Infinity;
  private lastKeyframeRequestMs = -Infinity;
  private inputSequence = 0;
  private closed = false;

  constructor(private readonly options: ViewerSessionOptions) {
    this.peer = createPeer('lobe-stream-viewer', options.iceServers, options.signaling);
    const { pc } = this.peer;
    pc.onStateChange((state) => options.onStateChange?.(state));
    pc.onTrack((track) => this.attachTrack(track));
    pc.onDataChannel((channel) => {
      const name = (Object.keys(CHANNELS) as ChannelName[]).find(
        (key) => CHANNELS[key].label === channel.getLabel(),
      );
      if (!name) return;
      this.channels.set(name, channel);
      if (name === 'clipboard') channel.onMessage((raw) => options.onClipboard?.(raw));
      if (name === 'files') channel.onMessage((raw) => options.onFiles?.(raw));
      if (name === 'control') {
        if (channel.isOpen()) queueMicrotask(() => options.onControlOpen?.());
        else channel.onOpen(() => options.onControlOpen?.());
        channel.onMessage((raw) => {
          const message = typeof raw === 'string' ? parseControlMessage(raw) : undefined;
          if (!message) return;
          if (message.type === 'pong') this.rttMs = performance.now() - message.t;
          else if (message.type === 'ping') this.sendControl({ t: message.t, type: 'pong' });
          else options.onControl(message);
        });
      }
    });

    this.timers.push(
      setInterval(() => this.tick(), TICK_MS),
      setInterval(() => this.sendStats(), STATS_INTERVAL_MS),
      setInterval(() => this.sendControl({ t: performance.now(), type: 'ping' }), PING_INTERVAL_MS),
    );
  }

  get controlOpen() {
    return this.channels.get('control')?.isOpen() ?? false;
  }

  /** The kind of path ICE settled on, once it has. */
  get link() {
    return this.peer.link();
  }

  sendControl(message: ControlMessage) {
    const channel = this.channels.get('control');
    if (!this.closed && channel?.isOpen()) channel.sendMessage(JSON.stringify(message));
  }

  sendClipboard(wire: Buffer | string) {
    const channel = this.channels.get('clipboard');
    if (this.closed || !channel?.isOpen()) return;
    if (typeof wire === 'string') channel.sendMessage(wire);
    else channel.sendMessageBinary(wire);
  }

  /** False with a publisher that predates the files channel. */
  get filesOpen() {
    return !this.closed && (this.channels.get('files')?.isOpen() ?? false);
  }

  sendFiles(wire: Buffer | string) {
    const channel = this.channels.get('files');
    if (this.closed || !channel?.isOpen()) return;
    if (typeof wire === 'string') channel.sendMessage(wire);
    else channel.sendMessageBinary(wire);
  }

  /** Stamps the input with the next sequence number and routes moves to the lossy pointer channel. */
  sendInput(message: DistributiveOmit<InputMessage, 's'>) {
    const isMove =
      message.t === 'mouse-move' || (message.t === 'touch' && message.phase === 'move');
    const channel = this.channels.get(isMove ? 'pointer' : 'input');
    if (this.closed || !channel?.isOpen()) return false;
    return channel.sendMessage(JSON.stringify({ ...message, s: ++this.inputSequence }));
  }

  requestKeyframe(nowMs = performance.now()) {
    if (
      !this.track?.isOpen() ||
      nowMs - this.lastKeyframeRequestMs < MIN_KEYFRAME_REQUEST_INTERVAL_MS
    )
      return;
    this.lastKeyframeRequestMs = nowMs;
    // Built here rather than track.requestKeyframe(): that one names the SSRC video arrived on, 0
    // before any did, and with an audio track beside it the publisher cannot route a PLI for SSRC 0
    // to the video track. Either declared video SSRC routes there.
    this.track.sendMessageBinary(buildPli(VIEWER_SSRC, this.lastVideoSsrc ?? VIDEO_SSRCS.h264));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    this.peer.close();
  }

  private attachTrack(track: Track) {
    if (track.mid() === AUDIO_MID) {
      this.audioTrack = track;
      track.setMediaHandler(new nodeDataChannel.RtcpReceivingSession());
      track.onMessage((message) => this.onAudioRtp(message));
      return;
    }
    this.track = track;
    track.setMediaHandler(new nodeDataChannel.RtcpReceivingSession());
    track.onMessage((message) => this.onRtp(message));
    // A still screen produces no frames, so nothing would ever reveal that a keyframe is missing.
    track.onOpen(() => this.requestKeyframe());
  }

  private onRtp(message: Buffer) {
    if (isRtcp(message)) return;
    const packet = parseRtp(message);
    const codec = packet && CODEC_BY_PAYLOAD_TYPE.get(packet.payloadType);
    if (!packet || !codec) return;
    const now = performance.now();
    let stream = this.streams.get(packet.payloadType);
    if (!stream || stream.ssrc !== packet.ssrc) {
      stream = {
        assembler: new FrameAssembler(codec),
        codec,
        nack: new NackTracker(),
        ssrc: packet.ssrc,
      };
      this.streams.set(packet.payloadType, stream);
    }
    this.lastVideoSsrc = packet.ssrc;
    this.stats.onPacket(message.length);
    stream.nack.onPacket(packet.sequence, now);
    this.deliver(stream, stream.assembler.push(packet, now), now);
  }

  private onAudioRtp(message: Buffer) {
    if (isRtcp(message)) return;
    const packet = parseRtp(message);
    if (!packet || packet.payloadType !== PAYLOAD_TYPES.opus) return;
    const sequence = this.audioSequence.unwrap(packet.sequence);
    // A late packet would play after the audio that followed it; dropping it costs 20 ms.
    if (sequence <= this.lastAudioSequence) return;
    this.lastAudioSequence = sequence;
    this.options.onAudio?.({ data: packet.payload, timestamp: packet.timestamp });
  }

  private deliver(stream: VideoStream, units: AccessUnit[], now: number) {
    for (const unit of units) {
      this.stats.onFrame(unit.timestamp, now);
      this.options.onAccessUnit({ ...unit, codec: stream.codec, receivedMs: now });
    }
    if (stream.assembler.needKeyframe) this.requestKeyframe(now);
  }

  private tick() {
    const now = performance.now();
    // About one RTT for a retransmission to arrive before the frame it belongs to is given up.
    const maxWaitMs = Math.min(300, Math.max(30, this.rttMs * 1.5 + 10));
    for (const stream of this.streams.values()) {
      const missing = stream.nack.due(now, Math.max(TICK_MS, this.rttMs));
      if (missing.length > 0 && this.track?.isOpen()) {
        this.track.sendMessageBinary(buildGenericNack(VIEWER_SSRC, stream.ssrc, missing));
      }
      this.deliver(stream, stream.assembler.expire(now, maxWaitMs).units, now);
    }
  }

  private sendStats() {
    const channel = this.channels.get('stats');
    for (const stream of this.streams.values()) this.stats.addLost(stream.nack.takeDetected());
    const report = this.stats.report(performance.now());
    if (!this.closed && channel?.isOpen()) channel.sendMessage(JSON.stringify(report));
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
