// Messages on the MessagePort between the stream host (utility process) and the viewer window.
import type { ControlMessage, InputMessage, StreamSource } from './protocol';

export const STREAM_VIEWER_PORT_CHANNEL = 'streamViewerPort';

/** Viewer-side input, before the transport stamps a sequence number on it. */
export type ViewerInput = InputMessage extends infer T
  ? T extends unknown
    ? Omit<T, 's'>
    : never
  : never;

export type HostToViewerMessage =
  | {
      codec: 'h264' | 'h265';
      /** Annex-B access unit, parameter sets in-band on keyframes. */
      data: ArrayBuffer;
      key: boolean;
      /** WebCodecs codec string derived from the SPS; present on keyframes. */
      codecString?: string;
      /**
       * The parameter sets differ from the previous keyframe's: a new encoder session (source
       * switch, resolution change), so the decoder is configured afresh.
       */
      paramSetsChanged: boolean;
      /** Wall clock (Date.now) when the host finished reassembling the access unit. */
      receivedWallMs: number;
      type: 'access-unit';
    }
  /** One 20 ms Opus packet (48 kHz stereo), in sending order. */
  | { data: ArrayBuffer; type: 'audio' }
  | {
      /** Publisher-side numbers, present only when the publisher runs in this process (loopback). */
      publisher?: {
        audioSent: number;
        bitrate: number;
        /** Cumulative counters along the pipeline, so a stall shows which stage stopped. */
        captured: number;
        encodeP50Ms: number;
        encoderDropped: number;
        keyframeRequests: number;
        queueDropped: number;
        sent: number;
      };
      /** Access units reassembled by this viewer so far. */
      received: number;
      rttMs: number;
      type: 'stats';
    }
  /** A control message from the publisher: sources, selected, error, boot progress, consent. */
  | { message: ControlMessage; type: 'control' }
  | { message: string; type: 'error' };

export type ViewerToHostMessage =
  /** What this window can decode, forwarded to the publisher once the connection is up. */
  | {
      decoders: { h264: boolean; hevc: boolean };
      type: 'hello';
      viewerName: string;
      /** This window's screen in pixels, the largest picture worth sending. */
      viewport: { height: number; width: number };
    }
  | { source: StreamSource; type: 'select' }
  /** The sound switch. */
  | { enabled: boolean; type: 'audio' }
  | { input: ViewerInput; type: 'input' }
  | { type: 'keyframe' }
  | { samples: number[]; type: 'probe-result' };
