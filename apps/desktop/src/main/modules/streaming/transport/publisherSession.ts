import {
  type ControlMessage,
  type InputMessage,
  parseControlMessage,
  parseInputMessage,
  parseStatsReport,
  type StatsReport,
} from '@lobechat/electron-client-ipc/streaming';
import nodeDataChannel, {
  type DataChannel,
  type H264RtpPacketizer,
  type H265RtpPacketizer,
  type RtpPacketizationConfig,
  type Track,
} from 'node-datachannel';

import { PointerOrder } from '../input/pointerOrder';
import { parseFeedback } from '../rtp/rtcp';
import type { IceServerInput } from './iceServers';
import { classifyLink } from './link';
import {
  AUDIO_MID,
  AUDIO_SSRC,
  type ChannelName,
  CHANNELS,
  createPeer,
  PAYLOAD_TYPES,
  RTP_MAX_FRAGMENT,
  VIDEO_MID,
  VIDEO_SSRCS,
} from './peer';
import type { SignalingChannel } from './signaling';

export type StreamCodec = 'h264' | 'h265';

export interface EncodedFrameInput {
  captureUs: number;
  /** AVCC access unit (4-byte big-endian length before each NAL unit). */
  data: Buffer;
  /** Raw parameter sets to send in-band before a keyframe. */
  paramSets?: Buffer[];
}

/** One 20 ms Opus packet. */
export interface EncodedAudioInput {
  captureUs: number;
  data: Buffer;
}

export interface PublisherSessionOptions {
  iceServers: IceServerInput[];
  /** A message on the clipboard channel (see clipboard/transfer). */
  onClipboard?: (raw: ArrayBuffer | Buffer | string) => void;
  onControl: (message: ControlMessage) => void;
  onFiles?: (raw: ArrayBuffer | Buffer | string) => void;
  onInput: (message: InputMessage) => void;
  onKeyframeRequest: () => void;
  onStateChange?: (state: string) => void;
  onStats: (report: StatsReport) => void;
  relayOnly?: boolean;
  signaling: SignalingChannel;
}

const CNAME = 'lobe-stream';
const PACING_INTERVAL_MS = 2;
const NACK_HISTORY_PACKETS = 4096;

/**
 * The sending end of a stream: offers one video m-line carrying H.264 and H.265 (switched without
 * renegotiation) and the DataChannels, packetizes encoded frames, answers NACKs from its history and
 * surfaces keyframe requests, receiver reports, control and ordered input.
 */
export class PublisherSession {
  private readonly peer;
  private readonly track: Track;
  private readonly audioTrack: Track;
  private readonly audioConfig: RtpPacketizationConfig;
  private readonly channels = {} as Record<ChannelName, DataChannel>;
  private readonly pointerOrder = new PointerOrder();
  private rtpConfig!: RtpPacketizationConfig;
  private codec?: StreamCodec;
  /**
   * One config per codec, kept for the session: a fresh config would restart its SSRC's sequence
   * numbers, which the viewer's SRTP replay check takes for old packets and drops.
   */
  private readonly configs = new Map<StreamCodec, RtpPacketizationConfig>();
  private readonly packetizers = new Map<StreamCodec, H264RtpPacketizer | H265RtpPacketizer>();
  // Spreads a large IDR over a few milliseconds instead of one burst a congested hop would drop.
  private pacingBitsPerSecond = 60_000_000;
  private closed = false;

  constructor(private readonly options: PublisherSessionOptions) {
    this.peer = createPeer(
      'lobe-stream-publisher',
      options.iceServers,
      options.signaling,
      options.relayOnly,
    );
    const { pc } = this.peer;
    pc.onStateChange((state) => options.onStateChange?.(state));

    // SendRecv so the viewer's track may send RTCP NACKs (a recvonly track refuses to send).
    const video = new nodeDataChannel.Video(VIDEO_MID, 'SendRecv');
    video.addH264Codec(PAYLOAD_TYPES.h264);
    video.addH265Codec(PAYLOAD_TYPES.h265);
    video.addSSRC(VIDEO_SSRCS.h264, CNAME);
    video.addSSRC(VIDEO_SSRCS.h265, CNAME);
    this.track = pc.addTrack(video);
    this.track.onMessage((message) => {
      if (parseFeedback(message).keyframe) options.onKeyframeRequest();
    });
    this.useCodec('h264');

    // Audio needs no feedback: a lost 20 ms packet is concealed, never retransmitted.
    const audio = new nodeDataChannel.Audio(AUDIO_MID, 'SendOnly');
    audio.addOpusCodec(PAYLOAD_TYPES.opus);
    audio.addSSRC(AUDIO_SSRC, CNAME);
    this.audioTrack = pc.addTrack(audio);
    this.audioConfig = new nodeDataChannel.RtpPacketizationConfig(
      AUDIO_SSRC,
      CNAME,
      PAYLOAD_TYPES.opus,
      48_000,
    );
    const audioPacketizer = new nodeDataChannel.RtpPacketizer(this.audioConfig);
    audioPacketizer.addToChain(new nodeDataChannel.RtcpSrReporter(this.audioConfig));
    this.audioTrack.setMediaHandler(audioPacketizer);

    for (const name of Object.keys(CHANNELS) as ChannelName[]) {
      this.channels[name] = pc.createDataChannel(CHANNELS[name].label, CHANNELS[name].init);
    }
    this.channels.control.onMessage((raw) => {
      const message = typeof raw === 'string' ? parseControlMessage(raw) : undefined;
      if (!message) return;
      if (message.type === 'ping') this.sendControl({ t: message.t, type: 'pong' });
      else options.onControl(message);
    });
    this.channels.input.onMessage((raw) => {
      const message = typeof raw === 'string' ? parseInputMessage(raw) : undefined;
      if (!message) return;
      this.pointerOrder.applied(message.s);
      options.onInput(message);
    });
    this.channels.pointer.onMessage((raw) => {
      const message = typeof raw === 'string' ? parseInputMessage(raw) : undefined;
      const isMove =
        message?.t === 'mouse-move' || (message?.t === 'touch' && message.phase === 'move');
      if (message && isMove && this.pointerOrder.acceptMove(message.s)) options.onInput(message);
    });
    this.channels.clipboard.onMessage((raw) => options.onClipboard?.(raw));
    this.channels.files.onMessage((raw) => options.onFiles?.(raw));
    this.channels.stats.onMessage((raw) => {
      const report = typeof raw === 'string' ? parseStatsReport(raw) : undefined;
      if (report) options.onStats(report);
    });

    pc.setLocalDescription();
  }

  get videoOpen() {
    return this.track.isOpen();
  }

  get controlOpen() {
    return this.channels.control.isOpen();
  }

  get audioOpen() {
    return this.audioTrack.isOpen();
  }

  /** Sends one Opus packet; its RTP timestamp follows capture time on the 48 kHz clock. */
  sendAudio(packet: EncodedAudioInput): boolean {
    if (this.closed || !this.audioTrack.isOpen()) return false;
    this.audioConfig.timestamp = Math.floor(packet.captureUs * 0.048) % 2 ** 32;
    this.audioTrack.sendMessageBinary(packet.data);
    return true;
  }

  /** Switches the packetizer; the caller follows with a keyframe in the new codec. */
  /** Switches the packetizer; the caller follows with a keyframe in the new codec. */
  useCodec(codec: StreamCodec) {
    if (codec === this.codec) return;
    this.attachPacketizer(codec);
  }

  /** The kind of path ICE settled on, once it has. */
  get link() {
    try {
      return classifyLink(this.peer.pc.getSelectedCandidatePair());
    } catch {
      return undefined;
    }
  }

  /** Paces video at a new rate; the packetizers are rebuilt over the same configs. */
  setPacing(bitsPerSecond: number) {
    if (bitsPerSecond === this.pacingBitsPerSecond) return;
    this.pacingBitsPerSecond = bitsPerSecond;
    this.packetizers.clear();
    if (this.codec) this.attachPacketizer(this.codec);
  }

  private attachPacketizer(codec: StreamCodec) {
    let config = this.configs.get(codec);
    if (!config) {
      config = new nodeDataChannel.RtpPacketizationConfig(
        VIDEO_SSRCS[codec],
        CNAME,
        PAYLOAD_TYPES[codec],
        90_000,
      );
      this.configs.set(codec, config);
    }
    let packetizer = this.packetizers.get(codec);
    if (!packetizer) {
      packetizer =
        codec === 'h264'
          ? new nodeDataChannel.H264RtpPacketizer('Length', config, RTP_MAX_FRAGMENT)
          : new nodeDataChannel.H265RtpPacketizer('Length', config, RTP_MAX_FRAGMENT);
      packetizer.addToChain(new nodeDataChannel.RtcpSrReporter(config));
      packetizer.addToChain(new nodeDataChannel.RtcpNackResponder(NACK_HISTORY_PACKETS));
      packetizer.addToChain(
        new nodeDataChannel.PacingHandler(this.pacingBitsPerSecond, PACING_INTERVAL_MS),
      );
      this.packetizers.set(codec, packetizer);
    }
    this.track.setMediaHandler(packetizer);
    this.rtpConfig = config;
    this.codec = codec;
  }

  /**
   * Returns false when the frame was not handed over (track not open yet or session closed). The
   * track's own result is not used: with pacing it reports false for every frame it queues.
   */
  sendVideo(frame: EncodedFrameInput): boolean {
    if (this.closed || !this.track.isOpen()) return false;
    this.rtpConfig.timestamp = Math.floor(frame.captureUs * 0.09) % 2 ** 32;
    let payload = frame.data;
    if (frame.paramSets?.length) {
      const prefixed = frame.paramSets.flatMap((set) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(set.length);
        return [length, set];
      });
      payload = Buffer.concat([...prefixed, frame.data]);
    }
    this.track.sendMessageBinary(payload);
    return true;
  }

  sendControl(message: ControlMessage) {
    const channel = this.channels.control;
    if (!this.closed && channel.isOpen()) channel.sendMessage(JSON.stringify(message));
  }

  sendClipboard(wire: Buffer | string) {
    const channel = this.channels.clipboard;
    if (this.closed || !channel.isOpen()) return;
    if (typeof wire === 'string') channel.sendMessage(wire);
    else channel.sendMessageBinary(wire);
  }

  sendFiles(wire: string) {
    const channel = this.channels.files;
    if (!this.closed && channel.isOpen()) channel.sendMessage(wire);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.peer.close();
  }
}
